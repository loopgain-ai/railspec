import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { type IntentGraph } from "../src/ir/schema";
import {
  RAILSPEC_LOOPGAIN_SCHEMA_VERSION,
  type ResetReason,
  type RootSignature,
  type VerificationPacket,
  VerificationPacketSchema,
  type VerificationScope,
  type VerifierStatus,
} from "../src/ir/contract";
import { sha256Hex } from "../src/ir/sha256";
import { parseGeneratedTestHeader } from "../src/engine/compiler";
import { detectGraphDrift } from "../src/engine/drift";
import {
  type AssertionFailureInput,
  buildDriftTierSignal,
  clusterAssertionFailures,
  parseTypeScriptErrors,
} from "../src/engine/signatures";
import { extractVerificationContext } from "../src/engine/verify-context";
import { normalizeRepoPath } from "../src/runtime/diff-gate";
import { resolveSpecFromDisk } from "./registry-client";
import { runWorkspaceDiffGate } from "./git-diff-gate";
import {
  captureShadowCheckpoint,
  resolveGitHead,
  resolveGitRoot,
} from "./checkpoint";
import { advanceEpisode, persistEpisodeResult } from "./episode-store";

export interface VerifyOptions {
  specPath: string;
  scope?: VerificationScope;
  lockedTestPaths?: string[];
  buildCmd?: string;
  testCmd?: string;
  sessionId?: string;
  episodeId?: string;
  newEpisode?: boolean;
  resetReason?: ResetReason;
  timeoutMs?: number;
  noCheckpoint?: boolean;
  repoRoot?: string;
}

export interface VerifyRunResult {
  packet: VerificationPacket;
  episodeLogPath: string;
}

interface CommandExecResult {
  status: VerifierStatus;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  errorDetail?: string;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const IGNORED_SCAN_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "dist-mcp",
  "dist-mcp-app",
  ".railspec",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  "coverage",
]);

function execBinary(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs: number
): CommandExecResult {
  const res = spawnSync(bin, args, {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });

  if (res.error) {
    const code = (res.error as NodeJS.ErrnoException).code;
    if (code === "ETIMEDOUT") {
      return {
        status: "timeout",
        exitCode: null,
        stdout: res.stdout ?? "",
        stderr: res.stderr ?? "",
        errorDetail: `Command timed out after ${timeoutMs}ms`,
      };
    }
    return {
      status: "infra_error",
      exitCode: null,
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
      errorDetail: res.error.message,
    };
  }

  if (res.signal === "SIGTERM" || res.signal === "SIGKILL") {
    return {
      status: "timeout",
      exitCode: null,
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
      errorDetail: `Command terminated by ${res.signal}`,
    };
  }

  if (res.status === 126 || res.status === 127) {
    return {
      status: "infra_error",
      exitCode: res.status,
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
      errorDetail: `Runner binary not executable or not found (exit ${res.status})`,
    };
  }

  return {
    status: "ok",
    exitCode: res.status ?? 0,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function execShell(
  cmd: string,
  cwd: string,
  timeoutMs: number
): CommandExecResult {
  const shellBin = process.platform === "win32" ? "cmd" : "sh";
  const shellArgs = process.platform === "win32" ? ["/c", cmd] : ["-c", cmd];
  return execBinary(shellBin, shellArgs, cwd, timeoutMs);
}

function discoverGeneratedTestFiles(
  repoRoot: string,
  specId: string
): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 3) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries.sort()) {
      if (IGNORED_SCAN_DIRS.has(entry)) continue;
      const full = join(dir, entry);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!st.isFile() || st.size > 512 * 1024) continue;
      if (!/\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs|cjs)$|^test_.*\.py$|_test\.py$/i.test(entry)) {
        continue;
      }
      try {
        const text = readFileSync(full, "utf8");
        const header = parseGeneratedTestHeader(text);
        if (header && header.id === specId) {
          found.push(normalizeRepoPath(relative(repoRoot, full)));
        }
      } catch {
        // Ignore unreadable files
      }
    }
  };
  walk(repoRoot, 0);
  return found;
}

function makeWorkspaceFileReader(baseRoot: string) {
  const canonicalRoot = existsSync(baseRoot)
    ? realpathSync(resolve(baseRoot))
    : resolve(baseRoot);
  const rootPrefix = canonicalRoot.endsWith(sep)
    ? canonicalRoot
    : `${canonicalRoot}${sep}`;
  return (relPath: string): string | null => {
    try {
      const candidate = resolve(canonicalRoot, relPath);
      if (!existsSync(candidate)) return null;
      const realCandidate = realpathSync(candidate);
      if (
        realCandidate !== canonicalRoot &&
        !realCandidate.startsWith(rootPrefix)
      ) {
        return null;
      }
      return readFileSync(realCandidate, "utf8");
    } catch {
      return null;
    }
  };
}

function extractTopFrame(stackOrMsg: string): string | undefined {
  for (const line of stackOrMsg.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (
      trimmed.startsWith("at ") &&
      !trimmed.includes("node_modules") &&
      !trimmed.includes("node:internal")
    ) {
      return trimmed;
    }
  }
  return undefined;
}

function matchAssertionIdFromTitle(
  title: string,
  graph: IntentGraph
): string | null {
  for (const a of graph.assertions) {
    if (title.startsWith(`${a.id}:`) || title === a.id || title.includes(a.id)) {
      return a.id;
    }
    const pySlug = `test_${a.id.replace(/[^a-zA-Z0-9_]/g, "_").toLowerCase()}`;
    if (title.toLowerCase().includes(pySlug)) {
      return a.id;
    }
  }
  return null;
}

/**
 * Parses Vitest `--reporter=json` output if present in stdout.
 */
function tryParseVitestJson(
  stdout: string,
  graph: IntentGraph
): { total: number; failures: AssertionFailureInput[] } | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  const jsonStart = trimmed.indexOf("{");
  const jsonEnd = trimmed.lastIndexOf("}");
  if (jsonStart === -1 || jsonEnd <= jsonStart) return null;

  try {
    const parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1)) as {
      numTotalTests?: number;
      testResults?: Array<{
        assertionResults?: Array<{
          title?: string;
          fullName?: string;
          status?: string;
          failureMessages?: string[];
        }>;
      }>;
    };
    if (!Array.isArray(parsed.testResults)) return null;

    let total = 0;
    const failures: AssertionFailureInput[] = [];

    for (const suite of parsed.testResults) {
      for (const ar of suite.assertionResults ?? []) {
        total += 1;
        if (ar.status === "failed") {
          const title = ar.title || ar.fullName || "unknown";
          const assertionId =
            matchAssertionIdFromTitle(title, graph) ?? title;
          const rawMsg = (ar.failureMessages ?? []).join("\n").trim();
          const errMatch = rawMsg.match(/^([A-Za-z]+Error):/);
          failures.push({
            assertionId,
            errorName: errMatch ? errMatch[1] : undefined,
            message: rawMsg || `Test failed: ${title}`,
            topFrame: extractTopFrame(rawMsg),
          });
        }
      }
    }

    return {
      total: typeof parsed.numTotalTests === "number" ? parsed.numTotalTests : total,
      failures,
    };
  } catch {
    return null;
  }
}

/**
 * Fallback parser for pytest / node --test / generic CLI test runners.
 */
function parseGenericTestOutput(
  combinedOutput: string,
  exitCode: number,
  graph: IntentGraph
): { total: number; failures: AssertionFailureInput[] } {
  const failures: AssertionFailureInput[] = [];
  const seenIds = new Set<string>();
  const lines = combinedOutput.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const isFailureLine =
      /^(?:FAILED|not ok|✖|FAIL\b|×)\s/i.test(line.trim()) ||
      /\bAssertionError\b/i.test(line);
    if (!isFailureLine) continue;

    const matchedId = matchAssertionIdFromTitle(line, graph);
    if (matchedId && !seenIds.has(matchedId)) {
      seenIds.add(matchedId);
      const contextLines = lines.slice(i, i + 6).join("\n");
      const errMatch = contextLines.match(/\b([A-Za-z]+Error):\s*([^\n]+)/);
      failures.push({
        assertionId: matchedId,
        errorName: errMatch ? errMatch[1] : undefined,
        message: errMatch ? errMatch[2].trim() : line.trim(),
        topFrame: extractTopFrame(contextLines),
      });
    }
  }

  // If runner exited non-zero and no assertion ID was explicitly matched in output,
  // scan full output for any assertion ID mentioned near error lines or emit a generic failure.
  if (exitCode !== 0 && failures.length === 0) {
    const firstErrLine =
      lines.find((l) => /Error:|FAIL|FAILED|not ok|✖/i.test(l))?.trim() ||
      `Test runner exited with status ${exitCode}`;
    const errMatch = firstErrLine.match(/\b([A-Za-z]+Error):\s*(.+)/);
    failures.push({
      assertionId: graph.assertions[0]?.id ?? "test_suite",
      errorName: errMatch ? errMatch[1] : undefined,
      message: errMatch ? errMatch[2].trim() : firstErrLine,
      topFrame: extractTopFrame(combinedOutput),
    });
  }

  const total = Math.max(graph.assertions.length, failures.length);
  return { total, failures };
}

/**
 * Runs RailSpec's Dense Verification Runner and emits a validated
 * `railspec.loopgain.v0.1` VerificationPacket logged to `.railspec/episodes/<episode_id>.jsonl`.
 */
export function runVerification(options: VerifyOptions): VerifyRunResult {
  const t0 = performance.now();
  const timeoutMs =
    typeof options.timeoutMs === "number" && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const scope: VerificationScope = options.scope ?? "full_suite";

  const resolvedSpecPath = (() => {
    const abs = resolve(options.specPath);
    try {
      return realpathSync(abs);
    } catch {
      return abs;
    }
  })();
  const specRawBytes = readFileSync(resolvedSpecPath, "utf8");
  const specSha256 = sha256Hex(specRawBytes);
  const resolved = resolveSpecFromDisk(resolvedSpecPath);
  const graph = resolved.graph;

  const specDir = dirname(resolvedSpecPath);
  const gitRoot = resolveGitRoot(options.repoRoot ?? specDir);
  const repoRootRaw = gitRoot ?? resolve(options.repoRoot ?? specDir);
  const repoRoot = (() => {
    try {
      return realpathSync(repoRootRaw);
    } catch {
      return repoRootRaw;
    }
  })();
  const specRelPath = normalizeRepoPath(relative(repoRoot, resolvedSpecPath));

  const currentHeadRef = gitRoot ? resolveGitHead(gitRoot) : null;

  // 1. Episode state & rotation (Hard Seam Invariant #4)
  const episode = advanceEpisode({
    repoRoot,
    specPath: specRelPath,
    specSha256,
    sessionId: options.sessionId,
    episodeId: options.episodeId,
    newEpisode: options.newEpisode,
    resetReason: options.resetReason,
    currentHeadRef,
  });

  // 2. Capture git shadow checkpoint (delta files_changed since iter-(N-1))
  const snap = captureShadowCheckpoint({
    repoRoot,
    sessionId: episode.sessionId,
    episodeId: episode.episodeId,
    iteration: episode.iteration,
    previousRef: episode.previousCheckpointRef,
    enabled: options.noCheckpoint !== true,
  });

  // 3. Discover or resolve locked generated assertion test files
  const explicitTests = (options.lockedTestPaths ?? [])
    .map((p) => {
      const abs = resolve(p);
      return abs.startsWith(`${repoRoot}${sep}`)
        ? normalizeRepoPath(relative(repoRoot, abs))
        : normalizeRepoPath(p);
    })
    .filter(Boolean);

  const lockedTestPaths =
    explicitTests.length > 0
      ? explicitTests
      : discoverGeneratedTestFiles(repoRoot, graph.id);

  // 4. Anti-Reward-Hacking Diff Gate (cumulative diff from episode baseline_ref)
  const diffGateRes = runWorkspaceDiffGate({
    specPath: resolvedSpecPath,
    graph,
    baseRef: episode.baselineRef,
    lockedTestPaths,
    repoRoot,
  });

  let verifierStatus: VerifierStatus = "ok";
  const allSignatures: RootSignature[] = [];

  // 5. Tier 1: build_type
  let buildRawCount = 0;
  let buildRootCount = 0;

  if (options.buildCmd) {
    const buildRes = execShell(options.buildCmd, repoRoot, timeoutMs);
    if (buildRes.status !== "ok") {
      verifierStatus = buildRes.status;
    } else {
      const combined = `${buildRes.stdout}\n${buildRes.stderr}`;
      const parsed = parseTypeScriptErrors(combined);
      if (parsed.raw_count > 0) {
        buildRawCount = parsed.raw_count;
        buildRootCount = parsed.root_count;
        allSignatures.push(...parsed.signatures);
      } else if (buildRes.exitCode !== 0) {
        const firstLine =
          combined
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find(Boolean) ?? `Build failed with exit code ${buildRes.exitCode}`;
        buildRawCount = 1;
        buildRootCount = 1;
        allSignatures.push({
          signature_id: `build_err_${sha256Hex(firstLine).slice(0, 6)}`,
          tier: "build_type",
          summary: firstLine.slice(0, 200),
          fanout_count: 1,
          affected_assertions: [],
        });
      }
    }
  } else if (existsSync(join(repoRoot, "tsconfig.json"))) {
    const localTsc = join(
      repoRoot,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "tsc.cmd" : "tsc"
    );
    if (existsSync(localTsc)) {
      const tscRes = execBinary(
        localTsc,
        ["--noEmit", "--pretty", "false"],
        repoRoot,
        timeoutMs
      );
      if (tscRes.status !== "ok") {
        verifierStatus = tscRes.status;
      } else {
        const combined = `${tscRes.stdout}\n${tscRes.stderr}`;
        const parsed = parseTypeScriptErrors(combined);
        buildRawCount = parsed.raw_count;
        buildRootCount = parsed.root_count;
        allSignatures.push(...parsed.signatures);
        if (tscRes.exitCode !== 0 && buildRawCount === 0) {
          buildRawCount = 1;
          buildRootCount = 1;
          allSignatures.push({
            signature_id: `ts_err_${sha256Hex(combined.slice(0, 300)).slice(0, 6)}`,
            tier: "build_type",
            summary:
              combined
                .split(/\r?\n/)
                .map((l) => l.trim())
                .find(Boolean)
                ?.slice(0, 200) ?? "TypeScript compilation failed",
            fanout_count: 1,
            affected_assertions: [],
          });
        }
      }
    }
  }

  // 6. Tier 2: assertions
  let assertionsRawCount = 0;
  let assertionsRootCount = 0;
  let assertionsTotal = graph.assertions.length;
  let assertionsFailedIds: string[] = [];
  let assertionsRan = false;

  if (verifierStatus === "ok") {
    if (options.testCmd) {
      const testRes = execShell(options.testCmd, repoRoot, timeoutMs);
      if (testRes.status !== "ok") {
        // Keep verifier_status: "ok" if build_type already cleanly reported compile errors
        if (buildRawCount === 0) {
          verifierStatus = testRes.status;
        }
      } else {
        assertionsRan = true;
        const vitestParsed = tryParseVitestJson(testRes.stdout, graph);
        const parsed =
          vitestParsed ??
          parseGenericTestOutput(
            `${testRes.stdout}\n${testRes.stderr}`,
            testRes.exitCode ?? 0,
            graph
          );
        assertionsTotal = parsed.total;
        const clustered = clusterAssertionFailures(parsed.failures);
        assertionsRawCount = clustered.raw_count;
        assertionsRootCount = clustered.root_count;
        assertionsFailedIds = clustered.failed_ids;
        allSignatures.push(...clustered.signatures);
      }
    } else if (
      lockedTestPaths.length > 0 ||
      (scope === "full_suite" && graph.assertions.length > 0)
    ) {
      let testRes: CommandExecResult | null = null;

      if (lockedTestPaths.length > 0) {
        const hasPy = lockedTestPaths.some((p) => p.endsWith(".py"));
        const hasMjs = lockedTestPaths.every((p) => /\.(?:mjs|cjs|js)$/.test(p));

        if (hasPy) {
          testRes = execBinary(
            "pytest",
            [...lockedTestPaths, "-q", "--tb=short"],
            repoRoot,
            timeoutMs
          );
        } else {
          const localVitest = join(
            repoRoot,
            "node_modules",
            ".bin",
            process.platform === "win32" ? "vitest.cmd" : "vitest"
          );
          if (existsSync(localVitest)) {
            testRes = execBinary(
              localVitest,
              ["run", ...lockedTestPaths, "--reporter=json"],
              repoRoot,
              timeoutMs
            );
          } else if (hasMjs) {
            testRes = execBinary(
              process.execPath,
              ["--test", ...lockedTestPaths],
              repoRoot,
              timeoutMs
            );
          }
        }
      }

      if (!testRes && scope === "full_suite" && graph.assertions.length > 0) {
        const pkgJsonPath = join(repoRoot, "package.json");
        if (existsSync(pkgJsonPath)) {
          try {
            const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
              scripts?: Record<string, unknown>;
            };
            const testScript =
              typeof pkg?.scripts?.test === "string"
                ? pkg.scripts.test.trim()
                : "";
            if (
              testScript &&
              !testScript.includes("no test specified")
            ) {
              const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
              testRes = execBinary(npmBin, ["test"], repoRoot, timeoutMs);
            }
          } catch {
            // Ignore malformed package.json
          }
        }
      }

      if (testRes) {
        if (testRes.status !== "ok") {
          if (buildRawCount === 0) {
            verifierStatus = testRes.status;
          }
        } else {
          assertionsRan = true;
          const vitestParsed = tryParseVitestJson(testRes.stdout, graph);
          const parsed =
            vitestParsed ??
            parseGenericTestOutput(
              `${testRes.stdout}\n${testRes.stderr}`,
              testRes.exitCode ?? 0,
              graph
            );
          assertionsTotal = parsed.total;
          const clustered = clusterAssertionFailures(parsed.failures);
          assertionsRawCount = clustered.raw_count;
          assertionsRootCount = clustered.root_count;
          assertionsFailedIds = clustered.failed_ids;
          allSignatures.push(...clustered.signatures);
        }
      }
    } else if (graph.assertions.length === 0) {
      assertionsRan = true;
    }
  }

  // 7. Tier 3: drift (errors only, per locked contract)
  const readWorkspaceFile = makeWorkspaceFileReader(repoRoot);
  const compiledTestText =
    lockedTestPaths.length > 0
      ? lockedTestPaths
          .map((p) => readWorkspaceFile(p) ?? "")
          .join("\n")
      : undefined;

  const driftReport = detectGraphDrift(graph, {
    compiledTestText,
    readWorkspaceFile,
    resolved: graph.extends?.length ? resolved : undefined,
  });
  const driftSignal = buildDriftTierSignal(driftReport.findings);
  allSignatures.push(...driftSignal.signatures);
  const driftRan = true;

  // 8. Observational context (delta files_changed since iter-(N-1))
  const context = extractVerificationContext({
    graph,
    filesChanged: snap.checkpoint.files_changed,
    deltaDiffText: snap.deltaDiffText,
  });

  // 9. Enforce Hard Seam Invariants on target_eligible
  const targetEligible =
    scope === "full_suite" &&
    verifierStatus === "ok" &&
    assertionsRan &&
    driftRan;

  const verifierDurationMs = Math.max(0, Math.round(performance.now() - t0));

  const packet: VerificationPacket = VerificationPacketSchema.parse({
    schema_version: RAILSPEC_LOOPGAIN_SCHEMA_VERSION,
    session_id: episode.sessionId,
    episode_id: episode.episodeId,
    reset_reason: episode.resetReason,
    iteration: episode.iteration,
    timestamp: new Date().toISOString(),
    spec: {
      path: specRelPath,
      sha256: specSha256,
    },
    verification_scope: scope,
    target_eligible: targetEligible,
    verifier_status: verifierStatus,
    checkpoint: snap.checkpoint,
    integrity: diffGateRes.verdict,
    error_signal: {
      tiers: {
        build_type: {
          raw_count: buildRawCount,
          root_count: buildRootCount,
        },
        assertions: {
          raw_count: assertionsRawCount,
          root_count: assertionsRootCount,
          total: assertionsTotal,
          failed_ids: assertionsFailedIds,
        },
        drift: {
          raw_count: driftSignal.raw_count,
          failed_checks: driftSignal.failed_checks,
        },
      },
      root_signatures: allSignatures,
    },
    context,
    telemetry: {
      verifier_duration_ms: verifierDurationMs,
      tokens_in: null,
      tokens_out: null,
      cost_usd: null,
    },
  });

  const episodeLogPath = persistEpisodeResult(
    repoRoot,
    {
      version: 1,
      session_id: episode.sessionId,
      episode_id: episode.episodeId,
      spec_path: specRelPath,
      spec_sha256: specSha256,
      iteration: episode.iteration,
      baseline_ref: episode.baselineRef,
      last_checkpoint_ref: snap.checkpoint.ref ?? episode.previousCheckpointRef,
      updated_at: packet.timestamp,
    },
    packet
  );

  return {
    packet,
    episodeLogPath,
  };
}
