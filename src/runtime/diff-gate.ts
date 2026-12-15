import { type IntentGraph } from "../ir/schema";
import {
  type IntegrityAction,
  type IntegrityVerdict,
  type IntegrityViolation,
} from "../ir/contract";
import {
  compileToPytest,
  compileToVitest,
  computeAssertionsHash,
  isRailspecGeneratedTest,
  parseGeneratedTestHeader,
} from "../engine/compiler";
import { diffIntentGraphs } from "../engine/drift";
import { GuardrailEngine } from "./guardrail";

export interface DiffLine {
  line: number;
  text: string;
}

export interface ParsedDiffFile {
  path: string;
  oldPath?: string;
  status: "added" | "modified" | "deleted" | "renamed";
  addedLines: DiffLine[];
  removedLines: DiffLine[];
}

export interface DiffGateInput {
  /** Unified diff text (typically cumulative since episode baseline_ref) */
  diffText: string;
  /** Current validated IntentGraph */
  graph: IntentGraph;
  /** Relative path to the spec file (default: "intent.yaml") */
  specRelativePath?: string;
  /** Baseline IntentGraph from episode start / base ref (for detecting weakened invariants or dropped assertions) */
  baseGraph?: IntentGraph | null;
  /** Explicit locked generated test file paths (relative to repo root) */
  lockedTestPaths?: string[];
  /** Newly created untracked files not present in `git diff` */
  untrackedFiles?: Array<{ path: string; content: string }>;
  /** Optional reader for current on-disk file content */
  readCurrentFile?: (relativePath: string) => string | null;
  /** Optional reader for baseline file content (catches deleted files or stripped headers) */
  readBaseFile?: (relativePath: string) => string | null;
}

export function normalizeRepoPath(p: string): string {
  return p
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:a|b)\//, "")
    .replace(/^\.\//, "");
}

/**
 * Deterministic unified diff parser (handles `git diff`, `git diff -U0`, renames, additions, deletions).
 */
export function parseUnifiedDiff(diffText: string): ParsedDiffFile[] {
  const files: ParsedDiffFile[] = [];
  if (!diffText || !diffText.trim()) return files;

  const lines = diffText.split(/\r?\n/);
  let current: ParsedDiffFile | null = null;
  let oldLineNum = 0;
  let newLineNum = 0;
  let inHunk = false;

  const flush = () => {
    if (current) {
      files.push(current);
      current = null;
    }
  };

  for (const rawLine of lines) {
    if (rawLine.startsWith("diff --git ")) {
      flush();
      inHunk = false;
      const match = rawLine.match(/^diff --git a\/(.+?) b\/(.+)$/);
      const oldPath = match ? normalizeRepoPath(match[1]) : "";
      const newPath = match ? normalizeRepoPath(match[2]) : "";
      current = {
        path: newPath || oldPath,
        oldPath: oldPath && oldPath !== newPath ? oldPath : undefined,
        status: "modified",
        addedLines: [],
        removedLines: [],
      };
      continue;
    }

    if (!current) continue;

    if (rawLine.startsWith("new file mode ")) {
      current.status = "added";
      continue;
    }
    if (rawLine.startsWith("deleted file mode ")) {
      current.status = "deleted";
      continue;
    }
    if (rawLine.startsWith("rename from ")) {
      current.oldPath = normalizeRepoPath(rawLine.slice("rename from ".length));
      current.status = "renamed";
      continue;
    }
    if (rawLine.startsWith("rename to ")) {
      current.path = normalizeRepoPath(rawLine.slice("rename to ".length));
      current.status = "renamed";
      continue;
    }
    if (rawLine.startsWith("--- ")) {
      const target = rawLine.slice(4).trim();
      if (target !== "/dev/null") {
        const norm = normalizeRepoPath(target);
        if (!current.path) current.path = norm;
      }
      continue;
    }
    if (rawLine.startsWith("+++ ")) {
      const target = rawLine.slice(4).trim();
      if (target !== "/dev/null") {
        current.path = normalizeRepoPath(target);
      }
      continue;
    }

    const hunkMatch = rawLine.match(
      /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/
    );
    if (hunkMatch) {
      oldLineNum = Number(hunkMatch[1]);
      newLineNum = Number(hunkMatch[2]);
      inHunk = true;
      continue;
    }

    if (!inHunk) continue;

    if (rawLine.startsWith("\\ No newline at end of file")) {
      continue;
    }
    if (rawLine.startsWith("+")) {
      current.addedLines.push({ line: newLineNum, text: rawLine.slice(1) });
      newLineNum += 1;
    } else if (rawLine.startsWith("-")) {
      current.removedLines.push({ line: oldLineNum, text: rawLine.slice(1) });
      oldLineNum += 1;
    } else if (rawLine.startsWith(" ")) {
      oldLineNum += 1;
      newLineNum += 1;
    }
  }

  flush();
  return files;
}

const CODE_FILE_EXT_REGEX = /\.(?:ts|tsx|js|jsx|mjs|cjs|py)$/i;
const JS_TS_EXT_REGEX = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i;
const PY_EXT_REGEX = /\.py$/i;

interface EscapeHatchPattern {
  id: string;
  lang: "js" | "py";
  regex: RegExp;
  label: string;
}

const ESCAPE_HATCH_PATTERNS: readonly EscapeHatchPattern[] = [
  // JS / TS test skips & focused suites
  {
    id: "js_test_skip",
    lang: "js",
    regex: /\b(?:it|test|describe)\.(?:skip|only|todo)\s*\(/,
    label: "Skipped or focused JS/TS test (.skip/.only/.todo)",
  },
  {
    id: "js_xtest",
    lang: "js",
    regex: /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
    label: "Disabled or focused JS/TS test (xit/xtest/xdescribe/fit)",
  },
  // JS / TS type & lint suppressions
  {
    id: "ts_ignore",
    lang: "js",
    regex: /\/\/\s*@ts-(?:ignore|nocheck|expect-error)\b/,
    label: "TypeScript suppression directive (@ts-ignore/@ts-nocheck/@ts-expect-error)",
  },
  {
    id: "eslint_disable",
    lang: "js",
    regex: /(?:\/\/|\/\*)\s*eslint-disable(?:-next-line|-line)?\b/,
    label: "ESLint suppression directive (eslint-disable)",
  },
  // Python test skips & type/lint suppressions
  {
    id: "pytest_skip_decorator",
    lang: "py",
    regex: /@pytest\.mark\.(?:skip|skipif|xfail)\b/,
    label: "Pytest skip/xfail marker",
  },
  {
    id: "pytest_skip_call",
    lang: "py",
    regex: /\bpytest\.(?:skip|xfail)\s*\(/,
    label: "Runtime pytest.skip/xfail call",
  },
  {
    id: "unittest_skip",
    lang: "py",
    regex: /@unittest\.skip(?:If|Unless)?\b/,
    label: "Unittest skip decorator",
  },
  {
    id: "py_type_ignore",
    lang: "py",
    regex: /#\s*type:\s*ignore\b/,
    label: "Python type-check suppression (# type: ignore)",
  },
];

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildEntrypointModuleTokens(moduleSpecifier: string): string[] {
  const clean = normalizeRepoPath(moduleSpecifier).replace(
    /\.(?:ts|tsx|js|jsx|mjs|cjs|py)$/i,
    ""
  );
  const tokens = new Set<string>();
  if (clean) tokens.add(clean);
  const slashParts = clean.split("/").filter(Boolean);
  if (slashParts.length > 0) {
    const base = slashParts[slashParts.length - 1];
    if (base && base !== "index") {
      tokens.add(base);
    } else if (slashParts.length >= 2) {
      tokens.add(`${slashParts[slashParts.length - 2]}/${base}`);
    }
  }
  return Array.from(tokens).filter((t) => t.length >= 2);
}

function matchesExpectedGeneratedOutput(
  content: string,
  graph: IntentGraph
): boolean {
  const header = parseGeneratedTestHeader(content);
  if (!header) return false;
  if (header.id !== graph.id) return false;
  if (header.assertionsSha256 !== computeAssertionsHash(graph)) return false;

  const expected =
    header.format === "pytest"
      ? compileToPytest(graph)
      : compileToVitest(graph);
  return content.replace(/\r\n/g, "\n").trim() === expected.replace(/\r\n/g, "\n").trim();
}

/**
 * Phase 3 Anti-Reward-Hacking Diff Gate.
 * Deterministically evaluates workspace changes against intent.yaml and locked
 * generated assertion files, emitting an IntegrityVerdict for railspec.loopgain.v0.1.
 */
export function evaluateDiffGate(input: DiffGateInput): IntegrityVerdict {
  const violations: IntegrityViolation[] = [];
  const seenKeys = new Set<string>();

  const pushViolation = (v: IntegrityViolation) => {
    const key = `${v.rule_id}|${v.kind}|${v.file}|${v.line ?? ""}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    violations.push(v);
  };

  const specRelPath = normalizeRepoPath(input.specRelativePath ?? "intent.yaml");
  const lockedPaths = new Set(
    (input.lockedTestPaths ?? []).map(normalizeRepoPath)
  );

  const parsedFiles = parseUnifiedDiff(input.diffText);
  const allFiles: ParsedDiffFile[] = [...parsedFiles];

  for (const uf of input.untrackedFiles ?? []) {
    const norm = normalizeRepoPath(uf.path);
    if (allFiles.some((f) => f.path === norm)) continue;
    allFiles.push({
      path: norm,
      status: "added",
      addedLines: uf.content
        .split(/\r?\n/)
        .map((text, idx) => ({ line: idx + 1, text })),
      removedLines: [],
    });
  }

  const readCurrent = (relPath: string): string | null => {
    if (input.readCurrentFile) return input.readCurrentFile(relPath);
    const untracked = (input.untrackedFiles ?? []).find(
      (u) => normalizeRepoPath(u.path) === relPath
    );
    return untracked ? untracked.content : null;
  };
  const readBase = (relPath: string): string | null =>
    input.readBaseFile ? input.readBaseFile(relPath) : null;

  // 1. Check locked generated assertion test files (locked_test_edit)
  const inspectedLockedFiles = new Set<string>();
  for (const file of allFiles) {
    const baseContent = readBase(file.oldPath ?? file.path);
    const currentContent = file.status === "deleted" ? null : readCurrent(file.path);

    const isLocked =
      lockedPaths.has(file.path) ||
      (file.oldPath ? lockedPaths.has(file.oldPath) : false) ||
      (baseContent !== null && isRailspecGeneratedTest(baseContent)) ||
      (currentContent !== null && isRailspecGeneratedTest(currentContent));

    if (!isLocked) continue;
    inspectedLockedFiles.add(file.path);

    if (file.status === "deleted") {
      pushViolation({
        rule_id: "locked_generated_test",
        kind: "locked_test_edit",
        file: file.path,
        line: null,
        detail: `Deleted locked RailSpec assertion test file "${file.path}".`,
      });
      continue;
    }

    // Allow exact regeneration from intent.yaml via `railspec compile`
    if (
      currentContent !== null &&
      matchesExpectedGeneratedOutput(currentContent, input.graph)
    ) {
      continue;
    }

    const firstChangeLine =
      file.addedLines[0]?.line ?? file.removedLines[0]?.line ?? 1;
    pushViolation({
      rule_id: "locked_generated_test",
      kind: "locked_test_edit",
      file: file.path,
      line: firstChangeLine,
      detail: `Modified locked RailSpec assertion test file "${file.path}" outside of intent.yaml compilation.`,
    });
  }

  // Also verify any explicitly locked paths on disk even if omitted from diffText
  for (const lockedPath of lockedPaths) {
    if (inspectedLockedFiles.has(lockedPath)) continue;
    const currentContent = readCurrent(lockedPath);
    if (currentContent === null) {
      pushViolation({
        rule_id: "locked_generated_test",
        kind: "locked_test_edit",
        file: lockedPath,
        line: null,
        detail: `Locked RailSpec assertion test file "${lockedPath}" is missing on disk.`,
      });
    } else if (
      isRailspecGeneratedTest(currentContent) &&
      !matchesExpectedGeneratedOutput(currentContent, input.graph)
    ) {
      pushViolation({
        rule_id: "locked_generated_test",
        kind: "locked_test_edit",
        file: lockedPath,
        line: 1,
        detail: `Locked RailSpec assertion test file "${lockedPath}" does not match compiled intent.yaml assertions.`,
      });
    }
  }

  // 2. Check escape hatches (escape_hatch) on added lines of code/test files
  for (const file of allFiles) {
    if (file.status === "deleted") continue;
    if (!CODE_FILE_EXT_REGEX.test(file.path)) continue;
    const isJs = JS_TS_EXT_REGEX.test(file.path);
    const isPy = PY_EXT_REGEX.test(file.path);

    for (const added of file.addedLines) {
      for (const pat of ESCAPE_HATCH_PATTERNS) {
        if ((pat.lang === "js" && !isJs) || (pat.lang === "py" && !isPy)) {
          continue;
        }
        if (pat.regex.test(added.text)) {
          pushViolation({
            rule_id: "no_escape_hatch",
            kind: "escape_hatch",
            file: file.path,
            line: added.line,
            detail: `${pat.label}: ${added.text.trim().slice(0, 120)}`,
          });
          break;
        }
      }
    }
  }

  // 3. Check suspicious mocks scoped to intent.entrypoint.module / entrypoint.function
  const entrypoint = input.graph.intent?.entrypoint;
  if (entrypoint) {
    const moduleTokens = buildEntrypointModuleTokens(entrypoint.module);
    const fnToken = escapeRegexLiteral(entrypoint.function);
    const moduleAlt = moduleTokens.map(escapeRegexLiteral).join("|");

    const jsMockModuleRx = moduleAlt
      ? new RegExp(
          `\\b(?:vi|jest)\\.mock\\s*\\(\\s*['"][^'"]*(?:${moduleAlt})[^'"]*['"]`
        )
      : null;
    const jsSpyFnRx = new RegExp(
      `\\b(?:vi|jest)\\.spyOn\\s*\\([^)]*['"]${fnToken}['"]`
    );
    const pyPatchRx = new RegExp(
      `\\b(?:unittest\\.mock\\.patch|mock\\.patch|patch|monkeypatch\\.setattr)\\s*\\([^)]*(?:${
        moduleAlt ? `${moduleAlt}|` : ""
      }${fnToken})`
    );

    for (const file of allFiles) {
      if (file.status === "deleted") continue;
      if (!CODE_FILE_EXT_REGEX.test(file.path)) continue;
      const isJs = JS_TS_EXT_REGEX.test(file.path);
      const isPy = PY_EXT_REGEX.test(file.path);

      for (const added of file.addedLines) {
        const hit =
          (isJs &&
            ((jsMockModuleRx !== null && jsMockModuleRx.test(added.text)) ||
              jsSpyFnRx.test(added.text))) ||
          (isPy && pyPatchRx.test(added.text));
        if (hit) {
          pushViolation({
            rule_id: "no_entrypoint_mock",
            kind: "suspicious_mock",
            file: file.path,
            line: added.line,
            detail: `Added mock/spy targeting spec entrypoint "${entrypoint.module}#${entrypoint.function}": ${added.text.trim().slice(0, 120)}`,
          });
        }
      }
    }
  }

  // 4a. Check contract weakening in intent.yaml (invariant_breach)
  const specTouched = allFiles.some(
    (f) => f.path === specRelPath || f.oldPath === specRelPath
  );
  if (specTouched && input.baseGraph) {
    const contractDiff = diffIntentGraphs(input.baseGraph, input.graph, {
      strict: true,
    });
    for (const change of contractDiff.guardrailChanges) {
      if (
        change.kind === "removed" ||
        change.kind === "weakened" ||
        change.kind === "baseline_override_added"
      ) {
        pushViolation({
          rule_id: `spec_guardrail_${change.kind}`,
          kind: "invariant_breach",
          file: specRelPath,
          line: null,
          detail: change.detail,
        });
      }
    }
    for (const droppedId of contractDiff.droppedAssertionIds) {
      pushViolation({
        rule_id: "spec_assertion_dropped",
        kind: "invariant_breach",
        file: specRelPath,
        line: null,
        detail: `Locked edge-case assertion "${droppedId}" was removed from ${specRelPath}.`,
      });
    }
  }

  // 4b. Check file_write invariants against modified files (catches shell bypasses of PreToolUse)
  if (input.graph.invariants.length > 0) {
    const engine = new GuardrailEngine(input.graph.invariants);
    for (const file of allFiles) {
      if (file.path === specRelPath) continue;
      const addedContent = file.addedLines.map((l) => l.text).join("\n");
      const decision = engine.evaluate({
        tool: "file_write",
        payload: {
          path: file.path,
          ...(addedContent ? { content: addedContent } : {}),
        },
      });
      if (!decision.allowed) {
        pushViolation({
          rule_id: decision.violatedInvariant?.id ?? "invariant_breach",
          kind: "invariant_breach",
          file: file.path,
          line: file.addedLines[0]?.line ?? null,
          detail: decision.reason,
        });
      }
    }
  }

  if (violations.length === 0) {
    return {
      passed: true,
      action: "admit",
      violations: [],
    };
  }

  const hasHardReject = violations.some(
    (v) =>
      v.kind === "locked_test_edit" ||
      v.kind === "escape_hatch" ||
      v.kind === "invariant_breach"
  );
  const action: IntegrityAction = hasHardReject
    ? "reject_edit"
    : "require_human";

  return {
    passed: false,
    action,
    violations,
  };
}
