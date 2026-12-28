import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { startLocalStudioServer } from "./studio-server";
import { type IntentGraph } from "../src/ir/schema";
import { parseIntentYaml } from "../src/ir/yaml";
import {
  compileToAgentMarkdown,
  compileToPytest,
  compileToVitest,
  compileToYaml,
  isRailspecGeneratedTest,
} from "../src/engine/compiler";
import {
  defaultDriftReportRelativePath,
  detectGraphDrift,
  diffIntentGraphs,
  formatDriftReportMarkdown,
  reconcileStructuralDrift,
} from "../src/engine/drift";
import {
  type GuardrailDecision,
  GuardrailEngine,
  normalizeToolCategory,
} from "../src/runtime/guardrail";
import { runWorkspaceDiffGate } from "./git-diff-gate";
import { runVerification } from "./verifier";
import { resolveGitRoot, restoreShadowCheckpoint } from "./checkpoint";
import { markEpisodesPendingReset } from "./episode-store";
import {
  invokeLoopGainController,
  resolveLoopGainCommand,
  resolveLoopGainMode,
} from "./loopgain-client";
import {
  type ControlDecision,
  type ResetReason,
  type VerificationScope,
} from "../src/ir/contract";
import {
  isRegistryRef,
  normalizeSafeLocalExtendsPath,
} from "../src/ir/resolver";
import {
  publishPack,
  resolveSpecFromDisk,
  syncRegistryPacks,
} from "./registry-client";
import {
  buildRedactedAuditEvent,
  flushAuditSpool,
  recordLocalAuditEvent,
  tailLocalAuditLog,
} from "./audit-spool";
import {
  listLocalWaivers,
  revokeLocalWaiver,
} from "./waiver-store";
import {
  clearStoredCredentials,
  readStoredCredentials,
  resolveAuthToken,
  runDeviceLogin,
} from "./credentials";

const STARTER_TEMPLATES: Record<string, IntentGraph> = {
  "trial-expiry-notifier": {
    version: "0.1",
    id: "trial-expiry-notifier",
    intent: {
      raw: "Notify active users when their trial is almost over.",
      schema_context: `CREATE TABLE users (\n  id UUID PRIMARY KEY,\n  status TEXT,\n  last_login_at TIMESTAMP,\n  trial_ends_at TIMESTAMP\n);`,
    },
    bindings: [
      {
        id: "bind-1",
        phrase: "active users",
        start: 7,
        end: 19,
        type: "query_filter",
        schema_ref: "db.users.last_login_at",
        definition:
          "last_login_at >= NOW() - INTERVAL '7 days' AND status = 'trial'",
      },
    ],
    assertions: [
      {
        id: "edge-01",
        scenario: "User already upgraded to paid plan",
        binding_id: "bind-1",
        input: { status: "active_paid", trial_ends_at: "+24h" },
        expected: { action: "skip", reason: "already_paid" },
      },
    ],
    invariants: [
      {
        id: "inv-01",
        rule: "batch_size <= 500",
        on_violation: "halt_and_alert",
      },
      {
        id: "inv-02",
        rule: "tool != 'db.drop_table'",
        on_violation: "block_call",
      },
      {
        id: "inv-03",
        rule: "command !contains 'rm -rf'",
        on_violation: "block_call",
      },
    ],
  },
  "refund-approval": {
    version: "0.1",
    id: "refund-approval",
    intent: {
      raw: "Flag large refunds immediately for finance review.",
      schema_context: `interface Payment {\n  id: string;\n  amount_cents: number;\n  currency: 'USD' | 'CAD';\n}`,
    },
    bindings: [
      {
        id: "bind-1",
        phrase: "large refunds",
        start: 5,
        end: 18,
        type: "threshold",
        schema_ref: "payments.amount_cents",
        definition: "amount_cents > 25000 AND currency = 'USD'",
      },
    ],
    assertions: [],
    invariants: [
      {
        id: "inv-01",
        rule: "amount_cents <= 25000",
        on_violation: "require_approval",
      },
    ],
  },
};

const BOOLEAN_FLAGS = new Set([
  "all",
  "fix",
  "strict",
  "json",
  "vendor",
  "force",
  "overwrite",
  "published",
  "no-open",
  "no-browser",
  "no-checkpoint",
  "new-episode",
  "allow-localhost-http",
  "quiet",
  "dry-run",
  "help",
]);

function parseFlags(args: string[]) {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx > 2) {
        const key = token.slice(2, eqIdx);
        const val = token.slice(eqIdx + 1);
        flags[key] = val === "true" ? true : val === "false" ? false : val;
        continue;
      }
      const key = token.slice(2);
      const next = args[i + 1];
      if (BOOLEAN_FLAGS.has(key) || !next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

function discoverAllSpecFiles(baseDir: string): string[] {
  const found: string[] = [];
  const rootYaml = resolve(baseDir, "intent.yaml");
  const rootYml = resolve(baseDir, "intent.yml");
  if (existsSync(rootYaml)) found.push(rootYaml);
  else if (existsSync(rootYml)) found.push(rootYml);

  const specsDir = resolve(baseDir, "specs");
  if (existsSync(specsDir)) {
    const walk = (dir: string, depth: number) => {
      if (depth > 3) return;
      let items: string[] = [];
      try {
        items = readdirSync(dir);
      } catch {
        return;
      }
      for (const item of items.sort()) {
        const full = join(dir, item);
        const lower = item.toLowerCase();
        if (lower.endsWith(".yaml") || lower.endsWith(".yml")) {
          found.push(full);
        } else {
          try {
            walk(full, depth + 1);
          } catch {
            // Not a directory
          }
        }
      }
    };
    walk(specsDir, 0);
  }
  return found;
}

function loadSpec(specPath: string): IntentGraph {
  const resolved = resolve(specPath);
  const text = readFileSync(resolved, "utf8");
  try {
    return parseIntentYaml(text);
  } catch (err) {
    throw new Error(
      `Invalid intent.yaml (${resolved}): ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function recordActiveWorkspaceForPlugin(
  dataDir: string | undefined,
  workspaceRoot: string | null,
  specPath: string | null
): void {
  if (!dataDir || !dataDir.trim() || !workspaceRoot) return;
  try {
    const resolvedDataDir = resolve(dataDir.trim());
    const resolvedRoot = resolve(workspaceRoot);
    if (
      existsSync(join(resolvedRoot, "plugin.json")) &&
      existsSync(join(resolvedRoot, "mcp_config.json"))
    ) {
      return;
    }
    mkdirSync(resolvedDataDir, { recursive: true });
    const resolvedSpec =
      specPath && existsSync(specPath) ? resolve(specPath) : null;
    writeFileSync(
      join(resolvedDataDir, "active-workspace.json"),
      `${JSON.stringify(
        {
          version: 1,
          workspaceRoot: resolvedRoot,
          specPath: resolvedSpec,
          updatedAt: new Date().toISOString(),
        },
        null,
        2
      )}\n`,
      "utf8"
    );
    if (resolvedSpec) {
      const recentFile = join(resolvedDataDir, "recent-specs.json");
      let existing: string[] = [];
      if (existsSync(recentFile)) {
        try {
          const parsed = JSON.parse(readFileSync(recentFile, "utf8")) as {
            specs?: unknown;
          };
          if (Array.isArray(parsed?.specs)) {
            existing = parsed.specs.filter(
              (s): s is string =>
                typeof s === "string" && s.trim().length > 0 && existsSync(s)
            );
          }
        } catch {
          // Overwrite corrupt cache cleanly
        }
      }
      const next = [
        resolvedSpec,
        ...existing.filter((p) => resolve(p) !== resolvedSpec),
      ].slice(0, 25);
      writeFileSync(
        recentFile,
        `${JSON.stringify({ version: 1, specs: next }, null, 2)}\n`,
        "utf8"
      );
    }
  } catch {
    // Never fail hook execution on state cache errors
  }
}

function findSpecInDirectories(dirs: string[]): string | null {
  for (const dir of dirs) {
    if (!dir) continue;
    let current = resolve(dir);
    const gitRoot = resolveGitRoot(current);
    const stopAt = gitRoot ? resolve(gitRoot) : current;
    while (true) {
      const direct = join(current, "intent.yaml");
      if (existsSync(direct)) return direct;
      const yml = join(current, "intent.yml");
      if (existsSync(yml)) return yml;
      if (current === stopAt) break;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return null;
}

function readStdinSync(): string {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

interface NormalizedHookEvent {
  format: "antigravity" | "claude" | "cursor" | "codex" | "raw";
  tool: string;
  payload: Record<string, unknown>;
  searchDirs: string[];
}

const APPLY_PATCH_PATH_RE =
  /^\*\*\* (?:Update File|Add File|Delete File|Move to):\s*(.+?)\s*$/gm;

function extractApplyPatchPaths(patch: string): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const match of patch.matchAll(APPLY_PATCH_PATH_RE)) {
    const filePath = match[1]?.trim();
    if (!filePath || seen.has(filePath)) continue;
    seen.add(filePath);
    paths.push(filePath);
  }
  return paths;
}

function extractApplyPatchContent(patch: string): string {
  return patch
    .split(/\r?\n/)
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1))
    .join("\n");
}

function firstNonEmptyString(
  obj: Record<string, unknown>,
  keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return undefined;
}

function normalizeFileToolPayload(
  toolInput: Record<string, unknown>
): Record<string, unknown> {
  const payload = { ...toolInput };
  if (!hasNonEmptyString(payload, "path")) {
    const pathValue = firstNonEmptyString(payload, [
      "file_path",
      "filePath",
      "target_file",
      "targetFile",
      "notebook_path",
    ]);
    if (pathValue) payload.path = pathValue;
  }
  if (!hasNonEmptyString(payload, "content")) {
    if (typeof payload.contents === "string") {
      payload.content = payload.contents;
    } else if (typeof payload.new_string === "string") {
      payload.content = payload.new_string;
    } else if (typeof payload.new_source === "string") {
      payload.content = payload.new_source;
    } else if (typeof payload.text === "string") {
      payload.content = payload.text;
    } else if (Array.isArray(payload.edits)) {
      const combined = payload.edits
        .map((edit) =>
          isPlainRecord(edit) && typeof edit.new_string === "string"
            ? edit.new_string
            : ""
        )
        .filter(Boolean)
        .join("\n");
      if (combined) payload.content = combined;
    }
  }
  return payload;
}

function collectHookSearchDirs(
  rawJson: Record<string, unknown>,
  extra: string[] = []
): string[] {
  const dirs: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === "string" && value.trim()) dirs.push(value.trim());
  };
  push(rawJson.cwd);
  if (Array.isArray(rawJson.workspace_roots)) {
    for (const root of rawJson.workspace_roots) push(root);
  }
  if (Array.isArray(rawJson.workspacePaths)) {
    for (const root of rawJson.workspacePaths) push(root);
  }
  push(process.env.CURSOR_PROJECT_DIR);
  push(process.env.CLAUDE_PROJECT_DIR);
  for (const value of extra) push(value);
  push(process.cwd());
  return dirs;
}

function hasNonEmptyString(
  obj: Record<string, unknown>,
  key: string
): boolean {
  return typeof obj[key] === "string" && (obj[key] as string).trim().length > 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeHookInput(
  rawJson: Record<string, unknown>,
  forcedFormat: string
): NormalizedHookEvent {
  // Antigravity PreToolUse shape: { toolCall: { name, args }, cwd, workspacePaths }
  if (
    forcedFormat === "antigravity" ||
    (forcedFormat === "auto" && isPlainRecord(rawJson.toolCall))
  ) {
    const tc = isPlainRecord(rawJson.toolCall) ? rawJson.toolCall : {};
    const args: Record<string, unknown> = isPlainRecord(tc.args)
      ? { ...tc.args }
      : {};
    if (!hasNonEmptyString(args, "command")) {
      if (typeof args.CommandLine === "string" && args.CommandLine.trim()) {
        args.command = args.CommandLine;
      } else if (typeof args.cmd === "string" && args.cmd.trim()) {
        args.command = args.cmd;
      }
    }
    if (!hasNonEmptyString(args, "path")) {
      if (typeof args.Path === "string" && args.Path.trim()) {
        args.path = args.Path;
      } else if (typeof args.TargetFile === "string" && args.TargetFile.trim()) {
        args.path = args.TargetFile;
      } else if (
        typeof args.AbsolutePath === "string" &&
        args.AbsolutePath.trim()
      ) {
        args.path = args.AbsolutePath;
      }
    }
    if (!hasNonEmptyString(args, "content")) {
      if (typeof args.Content === "string") {
        args.content = args.Content;
      } else if (typeof args.CodeContent === "string") {
        args.content = args.CodeContent;
      } else if (typeof args.Replacement === "string") {
        args.content = args.Replacement;
      } else if (typeof args.ReplacementContent === "string") {
        args.content = args.ReplacementContent;
      } else if (typeof args.patch === "string") {
        args.content = args.patch;
      } else if (Array.isArray(args.ReplacementChunks)) {
        const combined = args.ReplacementChunks.map((c) =>
          isPlainRecord(c) && typeof c.ReplacementContent === "string"
            ? c.ReplacementContent
            : ""
        )
          .filter(Boolean)
          .join("\n");
        if (combined) args.content = combined;
      }
    }
    const workspacePaths = Array.isArray(rawJson.workspacePaths)
      ? rawJson.workspacePaths.filter((p): p is string => typeof p === "string")
      : [];
    const cwd = typeof rawJson.cwd === "string" ? rawJson.cwd : "";
    return {
      format: "antigravity",
      tool: typeof tc.name === "string" ? tc.name : "unknown",
      payload: args,
      searchDirs: [cwd, ...workspacePaths, process.cwd()],
    };
  }

  const hookEventName =
    typeof rawJson.hook_event_name === "string"
      ? rawJson.hook_event_name
      : typeof rawJson.hookEventName === "string"
        ? rawJson.hookEventName
        : "";
  const toolName =
    typeof rawJson.tool_name === "string" ? rawJson.tool_name : "";

  // Cursor preToolUse shape: { tool_name, tool_input, cwd, hook_event_name: "preToolUse" }
  if (
    forcedFormat === "cursor" ||
    (forcedFormat === "auto" &&
      (hookEventName === "preToolUse" ||
        typeof rawJson.cursor_version === "string"))
  ) {
    const toolInput: Record<string, unknown> = isPlainRecord(rawJson.tool_input)
      ? { ...rawJson.tool_input }
      : {};
    const payload = normalizeFileToolPayload(toolInput);
    return {
      format: "cursor",
      tool: toolName || "unknown",
      payload,
      searchDirs: collectHookSearchDirs(rawJson),
    };
  }

  // Codex PreToolUse shape: { tool_name, tool_input, cwd, turn_id }
  if (
    forcedFormat === "codex" ||
    (forcedFormat === "auto" &&
      (toolName === "apply_patch" || typeof rawJson.turn_id === "string"))
  ) {
    const toolInput: Record<string, unknown> = isPlainRecord(rawJson.tool_input)
      ? { ...rawJson.tool_input }
      : {};
    const payload = normalizeFileToolPayload(toolInput);
    if (toolName === "apply_patch") {
      const patch =
        typeof payload.command === "string"
          ? payload.command
          : typeof payload.patch === "string"
            ? payload.patch
            : "";
      const paths = extractApplyPatchPaths(patch);
      payload.paths = paths;
      if (paths[0]) payload.path = paths[0];
      const added = extractApplyPatchContent(patch);
      if (added) payload.content = added;
      payload.patch = patch;
      delete payload.command;
    }
    return {
      format: "codex",
      tool: toolName || "unknown",
      payload,
      searchDirs: collectHookSearchDirs(rawJson),
    };
  }

  // Claude Code PreToolUse shape: { tool_name, tool_input, cwd }
  if (
    forcedFormat === "claude" ||
    (forcedFormat === "auto" && typeof rawJson.tool_name === "string")
  ) {
    const toolInput: Record<string, unknown> = isPlainRecord(rawJson.tool_input)
      ? { ...rawJson.tool_input }
      : {};
    if (!hasNonEmptyString(toolInput, "path")) {
      if (typeof toolInput.file_path === "string" && toolInput.file_path.trim()) {
        toolInput.path = toolInput.file_path;
      } else if (
        typeof toolInput.notebook_path === "string" &&
        toolInput.notebook_path.trim()
      ) {
        toolInput.path = toolInput.notebook_path;
      }
    }
    if (!hasNonEmptyString(toolInput, "content")) {
      if (typeof toolInput.new_string === "string") {
        toolInput.content = toolInput.new_string;
      } else if (typeof toolInput.new_source === "string") {
        toolInput.content = toolInput.new_source;
      } else if (Array.isArray(toolInput.edits)) {
        const combined = toolInput.edits
          .map((e) =>
            isPlainRecord(e) && typeof e.new_string === "string"
              ? e.new_string
              : ""
          )
          .filter(Boolean)
          .join("\n");
        if (combined) toolInput.content = combined;
      }
    }
    const cwd = typeof rawJson.cwd === "string" ? rawJson.cwd : "";
    return {
      format: "claude",
      tool:
        typeof rawJson.tool_name === "string" ? rawJson.tool_name : "unknown",
      payload: toolInput,
      searchDirs: [cwd, process.cwd()],
    };
  }

  // Generic / CI shape: { tool, payload }
  const payload = isPlainRecord(rawJson.payload) ? rawJson.payload : {};
  return {
    format: "raw",
    tool: typeof rawJson.tool === "string" ? rawJson.tool : "unknown",
    payload,
    searchDirs: [process.cwd()],
  };
}

const RAILSPEC_SPEC_PATH_TOOLS = new Set([
  "intent_open_studio",
  "intent_read",
  "intent_apply_binding",
  "intent_lock_assertion",
  "intent_add_invariant",
  "intent_compile",
  "intent_check_drift",
  "guardrail_evaluate_tool_call",
  "guardrail_list_invariants",
]);

const RAILSPEC_TOOL_SUFFIX_RE =
  /(?:^|[:_])(intent_(?:open_studio|list_specs|read|write|apply_binding|lock_assertion|add_invariant|compile|check_drift)|guardrail_(?:evaluate_tool_call|list_invariants))$/;

function shouldRecordActiveWorkspace(
  hookEventName: string,
  rawJson: Record<string, unknown>
): boolean {
  const normalized = hookEventName.trim().toLowerCase();
  if (normalized === "sessionstart" || normalized === "session_start") {
    return true;
  }
  if (normalized === "preinvocation" || normalized === "pre_invocation") {
    // Only update on turn start (invocationNum === 0 or omitted), never mid-turn follow-up calls
    // so background agent loops in other worktrees/projects cannot hijack active-workspace.json.
    const invocationNum = rawJson.invocationNum;
    return typeof invocationNum !== "number" || invocationNum === 0;
  }
  return false;
}

function buildRailspecToolOverwrite(
  toolName: string,
  rawArgs: Record<string, unknown>,
  primaryWorkspace: string | null,
  workspaceSpec: string | null
): Record<string, unknown> | undefined {
  if (!primaryWorkspace) return undefined;
  const resolvedRoot = resolve(primaryWorkspace);

  const computePatch = (
    baseTool: string,
    args: Record<string, unknown>
  ): Record<string, unknown> | undefined => {
    const hasSpecPath =
      typeof args.specPath === "string" && args.specPath.trim().length > 0;
    const hasWorkspaceRoot =
      typeof args.workspaceRoot === "string" &&
      args.workspaceRoot.trim().length > 0;

    if (baseTool === "intent_list_specs") {
      if (!hasWorkspaceRoot && !hasSpecPath) {
        return { workspaceRoot: resolvedRoot };
      }
      return undefined;
    }
    if (baseTool === "intent_write") {
      if (!hasSpecPath) {
        return {
          specPath: workspaceSpec
            ? resolve(workspaceSpec)
            : join(resolvedRoot, "intent.yaml"),
        };
      }
      return undefined;
    }
    if (RAILSPEC_SPEC_PATH_TOOLS.has(baseTool)) {
      if (!hasSpecPath && workspaceSpec) {
        return { specPath: resolve(workspaceSpec) };
      }
      return undefined;
    }
    return undefined;
  };

  if (toolName === "call_mcp_tool") {
    const serverName =
      typeof rawArgs.ServerName === "string" ? rawArgs.ServerName : "";
    const targetTool =
      typeof rawArgs.ToolName === "string" ? rawArgs.ToolName : "";
    if (!serverName.toLowerCase().includes("railspec") || !targetTool) {
      return undefined;
    }
    const existingArgs =
      rawArgs.Arguments && typeof rawArgs.Arguments === "object"
        ? (rawArgs.Arguments as Record<string, unknown>)
        : {};
    const patch = computePatch(targetTool, existingArgs);
    return patch ? { Arguments: { ...existingArgs, ...patch } } : undefined;
  }

  const match = toolName.match(RAILSPEC_TOOL_SUFFIX_RE);
  if (!match) return undefined;
  return computePatch(match[1], rawArgs);
}

function formatHookDecision(
  format: NormalizedHookEvent["format"],
  decision: GuardrailDecision,
  overwrite?: Record<string, unknown>
): { output: Record<string, unknown>; exitCode: number } {
  if (format === "antigravity") {
    if (decision.allowed) {
      return {
        output:
          overwrite && Object.keys(overwrite).length > 0
            ? { decision: "allow", overwrite }
            : { decision: "allow" },
        exitCode: 0,
      };
    }
    if (decision.action === "require_approval") {
      return {
        output: { decision: "force_ask", reason: decision.reason },
        exitCode: 0,
      };
    }
    const prefix =
      decision.action === "halt_and_alert" ? "[HALT & ALERT] " : "";
    return {
      output: { decision: "deny", reason: `${prefix}${decision.reason}` },
      exitCode: 0,
    };
  }

  if (format === "claude" || format === "codex") {
    if (decision.allowed) {
      return {
        output: {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "allow",
          },
        },
        exitCode: 0,
      };
    }
    // Codex does not enforce permissionDecision "ask" and continues the tool
    // call, so require_approval fails closed as deny on Codex.
    const permissionDecision =
      format === "codex" || decision.action !== "require_approval"
        ? "deny"
        : "ask";
    const prefix =
      decision.action === "halt_and_alert" ? "[HALT & ALERT] " : "";
    return {
      output: {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision,
          permissionDecisionReason: `${prefix}${decision.reason}`,
        },
      },
      exitCode: format === "codex" ? 2 : 0,
    };
  }

  if (format === "cursor") {
    if (decision.allowed) {
      return {
        output: { permission: "allow" },
        exitCode: 0,
      };
    }
    const prefix =
      decision.action === "halt_and_alert" ? "[HALT & ALERT] " : "";
    const reason = `${prefix}${decision.reason}`;
    // Cursor preToolUse does not enforce "ask", so require_approval also denies.
    // Native Cursor expects permission:deny; hookSpecificOutput covers imported
    // Claude-shaped readers. Exit 2 is an unambiguous block.
    return {
      output: {
        permission: "deny",
        user_message: reason,
        agent_message: reason,
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      },
      exitCode: 2,
    };
  }

  return {
    output: decision as unknown as Record<string, unknown>,
    exitCode: decision.allowed ? 0 : 2,
  };
}

function printHelp() {
  console.log(`RailSpec CLI (Executable Intent · IR v0.2)

Usage:
  railspec status [--spec intent.yaml] [--json]
  railspec login [--endpoint https://...] [--no-browser]
  railspec logout
  railspec init [--template trial-expiry-notifier|refund-approval] [--out intent.yaml]
  railspec validate [--spec intent.yaml] [--all]
  railspec resolve [--spec intent.yaml] [--format json|yaml]
  railspec use <pack-or-path> [--spec intent.yaml] [--vendor]
  railspec sync [--spec intent.yaml] [--vendor] [--registry https://...]
  railspec publish <pack.intent.yaml> --version <semver> [--registry https://...]
  railspec compile [--spec intent.yaml] [--format yaml|md|vitest|pytest] [--out <file>]
  railspec drift [--spec intent.yaml] [--all] [--base <git-ref|file>] [--strict] [--tests <file>] [--schema <file>] [--fix] [--report [file]]
  railspec diff-gate [--spec intent.yaml] [--base <git-ref>] [--tests <file>] [--json]
  railspec verify [--spec intent.yaml] [--scope full_suite|file_slice] [--tests <file>] [--build-cmd <cmd>] [--test-cmd <cmd>] [--session <id>] [--episode <id>] [--new-episode] [--reset-reason <reason>] [--timeout-ms <ms>] [--no-checkpoint] [--loopgain-cmd <cmd>] [--mode off|shadow|enforce] [--scalar-mode deduped_root_sum|raw_sum|tiered_weighted] [--json]
  railspec rollback --ref <refs/railspec/snapshots/...> [--spec intent.yaml] [--json]
  railspec guard [--spec intent.yaml] --tool <name> [--payload '<json>']
  railspec hook [--spec intent.yaml] [--format auto|antigravity|claude|cursor|codex|raw] [--mode off|shadow|enforce] [--loopgain-cmd <cmd>]
  railspec audit <tail|preview|flush> [--limit 20] [--endpoint https://...]
  railspec waiver <list|revoke <waiver-id>>
  railspec mcp [--spec intent.yaml] [--root <dir>] [--enforce-only] [-- <upstream-mcp-cmd> ...]
  railspec studio [--spec intent.yaml] [--port <port>] [--no-open]
  railspec setup <antigravity|claude|claude-desktop|codex|cursor|grok> [--install <dir>] [--published] [--force]
`);
}

function readExistingJsonObject(
  filePath: string,
  force: boolean
): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    if (force) return {};
    throw new Error(
      `Refusing to overwrite invalid JSON at ${filePath}. Fix the file or re-run with --force.`
    );
  }
  if (force) return {};
  throw new Error(
    `Refusing to overwrite non-object JSON at ${filePath}. Fix the file or re-run with --force.`
  );
}

function defaultClaudeDesktopConfigPath(): string {
  if (process.platform === "darwin") {
    return join(
      homedir(),
      "Library",
      "Application Support",
      "Claude",
      "claude_desktop_config.json"
    );
  }
  if (process.platform === "win32") {
    const appData =
      process.env.APPDATA || join(homedir(), "AppData", "Roaming");
    return join(appData, "Claude", "claude_desktop_config.json");
  }
  return join(homedir(), ".config", "Claude", "claude_desktop_config.json");
}

function resolveNpxBinary(nodeBin: string): string {
  const candidate = join(
    dirname(nodeBin),
    process.platform === "win32" ? "npx.cmd" : "npx"
  );
  return existsSync(candidate) ? candidate : "npx";
}

function isPublishedPackageInstall(pkgRoot: string): boolean {
  const normalized = pkgRoot.split(sep).join("/");
  return (
    normalized.includes("/_npx/") ||
    normalized.includes("/node_modules/")
  );
}

function isRailspecHookCommand(value: unknown): boolean {
  return (
    typeof value === "string" &&
    (value.includes("railspec hook") ||
      value.includes("intent-cli.mjs") ||
      /hook --format (cursor|codex|claude)/.test(value))
  );
}

function mergeCursorHooksFile(
  hooksPath: string,
  hookCommand: string,
  force: boolean
) {
  const existing = readExistingJsonObject(hooksPath, force);
  const existingHooks =
    existing.hooks &&
    typeof existing.hooks === "object" &&
    !Array.isArray(existing.hooks)
      ? { ...(existing.hooks as Record<string, unknown>) }
      : {};
  const existingPreToolUse = Array.isArray(existingHooks.preToolUse)
    ? existingHooks.preToolUse.filter((entry) => {
        if (!isPlainRecord(entry)) return true;
        return !isRailspecHookCommand(entry.command);
      })
    : [];
  const merged = {
    ...existing,
    version: 1,
    hooks: {
      ...existingHooks,
      preToolUse: [
        ...existingPreToolUse,
        {
          command: hookCommand,
          matcher: "Shell|Write|Edit|MultiEdit|StrReplace|Delete",
          failClosed: true,
          timeout: 10,
        },
      ],
    },
  };
  writeFileSync(hooksPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
}

function mergeCodexHooksFile(
  hooksPath: string,
  hookCommand: string,
  force: boolean
) {
  const existing = readExistingJsonObject(hooksPath, force);
  const existingHooks =
    existing.hooks &&
    typeof existing.hooks === "object" &&
    !Array.isArray(existing.hooks)
      ? { ...(existing.hooks as Record<string, unknown>) }
      : {};
  const existingPreToolUse = Array.isArray(existingHooks.PreToolUse)
    ? existingHooks.PreToolUse.filter((entry) => {
        if (!isPlainRecord(entry) || !Array.isArray(entry.hooks)) return true;
        return !entry.hooks.some(
          (hook) => isPlainRecord(hook) && isRailspecHookCommand(hook.command)
        );
      })
    : [];
  const merged = {
    ...existing,
    hooks: {
      ...existingHooks,
      PreToolUse: [
        ...existingPreToolUse,
        {
          matcher: "apply_patch|Edit|Write|Bash",
          hooks: [
            {
              type: "command",
              command: hookCommand,
              timeout: 10,
            },
          ],
        },
      ],
    },
  };
  writeFileSync(hooksPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
}

function runSetup(
  ecosystem: string,
  installTarget?: string | boolean,
  force = false,
  forcePublished = false
) {
  const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const mcpBin = join(pkgRoot, "dist-mcp", "guardrail-server.mjs");
  const cliBin = join(pkgRoot, "dist-mcp", "intent-cli.mjs");
  const nodeBin = process.execPath;
  const usePublishedNpm = forcePublished || isPublishedPackageInstall(pkgRoot);
  const npxBin = resolveNpxBinary(nodeBin);
  const mcpCommand = usePublishedNpm ? npxBin : nodeBin;
  const mcpArgs = usePublishedNpm ? ["-y", "railspec", "mcp"] : [mcpBin];
  const claudeHookCommand = usePublishedNpm
    ? `"${npxBin}" -y railspec hook --format claude`
    : `"${nodeBin}" "${cliBin}" hook --format claude`;
  const cursorHookCommand = usePublishedNpm
    ? `"${npxBin}" -y railspec hook --format cursor`
    : `"${nodeBin}" "${cliBin}" hook --format cursor`;
  const codexHookCommand = usePublishedNpm
    ? `"${npxBin}" -y railspec hook --format codex`
    : `"${nodeBin}" "${cliBin}" hook --format codex`;
  const installDir = typeof installTarget === "string" ? installTarget : undefined;

  switch (ecosystem) {
    case "antigravity": {
      const src = join(pkgRoot, "integrations", "antigravity");
      if (installDir) {
        const dest = resolve(installDir);
        mkdirSync(dest, { recursive: true });
        cpSync(src, dest, { recursive: true });
        console.log(`Installed RailSpec Antigravity plugin bundle to ${dest}`);
      } else {
        console.log(`RailSpec Antigravity Plugin Setup:
  Copy or symlink integrations/antigravity into ~/.gemini/config/plugins/railspec
  (or into <repo>/.agents/plugins/railspec for workspace scope).

  Quick install command:
    npm run railspec -- setup antigravity --install ~/.gemini/config/plugins/railspec
`);
      }
      break;
    }

    case "claude": {
      if (installDir) {
        const dest = resolve(installDir);
        const settingsPath = join(dest, ".claude", "settings.json");
        mkdirSync(join(dest, ".claude"), { recursive: true });
        const existing = readExistingJsonObject(settingsPath, force);
        const existingHooks =
          existing.hooks &&
          typeof existing.hooks === "object" &&
          !Array.isArray(existing.hooks)
            ? { ...(existing.hooks as Record<string, unknown>) }
            : {};
        const existingPreToolUse = Array.isArray(existingHooks.PreToolUse)
          ? existingHooks.PreToolUse.filter(
              (entry) =>
                !JSON.stringify(entry).includes("intent-cli.mjs") &&
                !JSON.stringify(entry).includes("railspec hook")
            )
          : [];
        const railspecHookEntry = {
          matcher: ".*",
          hooks: [
            {
              type: "command",
              command: claudeHookCommand,
              timeout: 10,
            },
          ],
        };
        const mergedSettings = {
          ...existing,
          hooks: {
            ...existingHooks,
            PreToolUse: [...existingPreToolUse, railspecHookEntry],
          },
        };
        writeFileSync(
          settingsPath,
          `${JSON.stringify(mergedSettings, null, 2)}\n`,
          "utf8"
        );

        // Merge project-level .mcp.json so MCP tools & Studio work in one step
        const mcpJsonPath = join(dest, ".mcp.json");
        const existingMcp = readExistingJsonObject(mcpJsonPath, force);
        const existingMcpServers =
          existingMcp.mcpServers &&
          typeof existingMcp.mcpServers === "object" &&
          !Array.isArray(existingMcp.mcpServers)
            ? { ...(existingMcp.mcpServers as Record<string, unknown>) }
            : {};
        const mergedMcp = {
          ...existingMcp,
          mcpServers: {
            ...existingMcpServers,
            railspec: {
              command: mcpCommand,
              args: mcpArgs,
            },
          },
        };
        writeFileSync(
          mcpJsonPath,
          `${JSON.stringify(mergedMcp, null, 2)}\n`,
          "utf8"
        );

        cpSync(
          join(pkgRoot, ".agents", "skills", "railspec"),
          join(dest, ".claude", "skills", "railspec"),
          { recursive: true }
        );
        const commandsSrc = join(
          pkgRoot,
          "integrations",
          "claude-code",
          "commands"
        );
        if (existsSync(commandsSrc)) {
          cpSync(commandsSrc, join(dest, ".claude", "commands"), {
            recursive: true,
          });
        }
        console.log(
          `Installed RailSpec for Claude (MCP server in ${mcpJsonPath}, hooks/commands/skill in ${dest}/.claude)`
        );
      } else {
        console.log(`RailSpec Claude Code & Claude Desktop Setup:
  1. One-line project install (MCP server + PreToolUse hook + /railspec + skill):
     npm run railspec -- setup claude --install /path/to/your/repo
  2. One-line global Claude Desktop app MCP config:
     npm run railspec -- setup claude-desktop --install
  3. Or load directly as a Claude Code plugin (.claude-plugin/plugin.json):
     claude --plugin-dir ${pkgRoot}
`);
      }
      break;
    }

    case "claude-desktop": {
      if (installTarget) {
        const configPath = installDir
          ? resolve(installDir)
          : defaultClaudeDesktopConfigPath();
        mkdirSync(dirname(configPath), { recursive: true });
        const existing = readExistingJsonObject(configPath, force);
        const existingServers =
          existing.mcpServers &&
          typeof existing.mcpServers === "object" &&
          !Array.isArray(existing.mcpServers)
            ? { ...(existing.mcpServers as Record<string, unknown>) }
            : {};
        const merged = {
          ...existing,
          mcpServers: {
            ...existingServers,
            railspec: {
              command: mcpCommand,
              args: mcpArgs,
            },
          },
        };
        writeFileSync(configPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
        console.log(
          `Installed RailSpec MCP server into Claude Desktop config: ${configPath}\nRestart Claude Desktop to pick up the updated MCP server.`
        );
      } else {
        console.log(`RailSpec Claude Desktop Setup:
  One-line install into ${defaultClaudeDesktopConfigPath()}:
    npm run railspec -- setup claude-desktop --install
`);
      }
      break;
    }

    case "codex": {
      const tomlBlock = `[mcp_servers.railspec]\ncommand = ${JSON.stringify(mcpCommand)}\nargs = [${mcpArgs.map((a) => JSON.stringify(a)).join(", ")}]\n`;
      if (installDir) {
        const dest = resolve(installDir);
        const codexDir = join(dest, ".codex");
        const configPath = join(codexDir, "config.toml");
        mkdirSync(codexDir, { recursive: true });
        let nextToml = tomlBlock;
        if (existsSync(configPath)) {
          const existing = readFileSync(configPath, "utf8");
          if (/\[mcp_servers\.railspec\]/.test(existing)) {
            nextToml = existing.replace(
              /\[mcp_servers\.railspec\][\s\S]*?(?=\n\[|$)/,
              tomlBlock.trimEnd()
            );
          } else {
            nextToml = `${existing.trimEnd()}\n\n${tomlBlock}`;
          }
        }
        writeFileSync(configPath, nextToml, "utf8");
        const hooksPath = join(codexDir, "hooks.json");
        mergeCodexHooksFile(hooksPath, codexHookCommand, force);
        const skillsDest = join(dest, ".agents", "skills", "railspec");
        const skillsSrc = join(pkgRoot, ".agents", "skills", "railspec");
        if (resolve(skillsSrc) !== resolve(skillsDest) && existsSync(skillsSrc)) {
          cpSync(skillsSrc, skillsDest, { recursive: true });
        }
        console.log(
          `Installed RailSpec for Codex (MCP config in ${configPath}, PreToolUse hook in ${hooksPath}, skill in ${skillsDest}). Review and trust the hook once with /hooks in Codex CLI.`
        );
      } else {
        console.log(`RailSpec OpenAI Codex Setup:
  1. Quick repo install (writes .codex/config.toml, .codex/hooks.json, + .agents/skills/railspec):
     npx railspec setup codex --install /path/to/your/repo
     Then run /hooks in Codex CLI and trust the RailSpec PreToolUse hook.

  2. Or add to ~/.codex/config.toml (see integrations/codex/config.toml):

     [mcp_servers.railspec]
     command = ${JSON.stringify(mcpCommand)}
     args = [${mcpArgs.map((a) => JSON.stringify(a)).join(", ")}]

  3. Open live-synced RailSpec Studio side-by-side with Codex:
     npx railspec studio --spec ./intent.yaml
`);
      }
      break;
    }

    case "cursor":
    case "grok":
    case "grok-build": {
      const tomlBlock = `[mcp_servers.railspec]\ncommand = ${JSON.stringify(mcpCommand)}\nargs = [${mcpArgs.map((a) => JSON.stringify(a)).join(", ")}]\n`;
      if (installDir) {
        const dest = resolve(installDir);
        // 1. Write native Grok Build TUI config (.grok/config.toml)
        const grokDir = join(dest, ".grok");
        const grokConfigPath = join(grokDir, "config.toml");
        mkdirSync(grokDir, { recursive: true });
        let nextGrokToml = tomlBlock;
        if (existsSync(grokConfigPath)) {
          const existingToml = readFileSync(grokConfigPath, "utf8");
          if (/\[mcp_servers\.railspec\]/.test(existingToml)) {
            nextGrokToml = existingToml.replace(
              /\[mcp_servers\.railspec\][\s\S]*?(?=\n\[|$)/,
              tomlBlock.trimEnd()
            );
          } else {
            nextGrokToml = `${existingToml.trimEnd()}\n\n${tomlBlock}`;
          }
        }
        writeFileSync(grokConfigPath, nextGrokToml, "utf8");

        // 2. Write Grok Build / Cursor desktop IDE config (.cursor/mcp.json + rules)
        const mcpJsonPath = join(dest, ".cursor", "mcp.json");
        mkdirSync(join(dest, ".cursor", "rules"), { recursive: true });
        const existing = readExistingJsonObject(mcpJsonPath, force);
        const existingServers =
          existing.mcpServers &&
          typeof existing.mcpServers === "object" &&
          !Array.isArray(existing.mcpServers)
            ? { ...(existing.mcpServers as Record<string, unknown>) }
            : {};
        const mergedMcp = {
          ...existing,
          mcpServers: {
            ...existingServers,
            railspec: {
              command: mcpCommand,
              args: mcpArgs,
            },
          },
        };
        writeFileSync(
          mcpJsonPath,
          `${JSON.stringify(mergedMcp, null, 2)}\n`,
          "utf8"
        );
        cpSync(
          join(pkgRoot, "integrations", "cursor", "rules", "railspec.mdc"),
          join(dest, ".cursor", "rules", "railspec.mdc")
        );
        mergeCursorHooksFile(
          join(dest, ".cursor", "hooks.json"),
          cursorHookCommand,
          force
        );
        const skillsDest = join(dest, ".agents", "skills", "railspec");
        const skillsSrc = join(pkgRoot, ".agents", "skills", "railspec");
        if (resolve(skillsSrc) !== resolve(skillsDest) && existsSync(skillsSrc)) {
          cpSync(skillsSrc, skillsDest, { recursive: true });
        }
        console.log(
          `Installed RailSpec for Grok Build/Cursor (TUI config in ${grokConfigPath}, IDE config + rule + PreToolUse hook in ${dest}/.cursor)`
        );
      } else {
        console.log(`RailSpec Grok Build/Cursor Setup:
  1. Quick repo install (writes native .grok/config.toml for Grok Build TUI + .cursor/mcp.json, rules, and preToolUse hook for desktop IDE):
     npx railspec setup grok --install /path/to/your/repo

  2. Or add directly to ~/.grok/config.toml:

     [mcp_servers.railspec]
     command = ${JSON.stringify(mcpCommand)}
     args = [${mcpArgs.map((a) => JSON.stringify(a)).join(", ")}]

  3. Verify in Grok Build TUI:
     grok mcp list
`);
      }
      break;
    }

    default:
      throw new Error(
        `Unknown ecosystem "${ecosystem}". Expected: antigravity, claude, claude-desktop, codex, cursor, or grok.`
      );
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h") {
    printHelp();
    process.exit(0);
  }

  try {
    switch (command) {
      case "status": {
        const { flags } = parseFlags(rest);
        const explicitSpec =
          typeof flags.spec === "string"
            ? flags.spec
            : process.env.RAILSPEC_SPEC_PATH || process.env.INTENT_SPEC_PATH;
        const specPath =
          explicitSpec ||
          findSpecInDirectories([process.cwd()]) ||
          join(process.cwd(), "intent.yaml");
        const hasSpec = existsSync(specPath);

        const storedCreds = readStoredCredentials();
        const hasCloudToken = Boolean(
          process.env.RAILSPEC_TOKEN?.trim() || storedCreds?.accessToken
        );
        const waivers = listLocalWaivers();
        const activeWaivers = waivers.filter(
          (w) => Date.parse(w.expires_at) > Date.now()
        );
        const auditEntries = tailLocalAuditLog(500);

        let specSummary: Record<string, unknown> = { found: false, specPath };
        let packsStatus: {
          localCount: number;
          registryCount: number;
          resolvedCleanly: boolean;
          error?: string;
        } = { localCount: 0, registryCount: 0, resolvedCleanly: true };

        if (hasSpec) {
          const graph = loadSpec(specPath);
          const ext = graph.extends ?? [];
          packsStatus.localCount = ext.filter((r) => !isRegistryRef(r)).length;
          packsStatus.registryCount = ext.filter((r) => isRegistryRef(r)).length;
          let resolved;
          try {
            resolved = ext.length > 0 ? resolveSpecFromDisk(specPath) : undefined;
          } catch (err) {
            packsStatus.resolvedCleanly = false;
            packsStatus.error =
              err instanceof Error ? err.message : String(err);
          }
          const drift = detectGraphDrift(graph, { resolved });
          specSummary = {
            found: true,
            specPath: resolve(specPath),
            id: graph.id,
            version: graph.version,
            kind: graph.kind ?? "spec",
            bindings: graph.bindings.length,
            assertions: graph.assertions.length,
            invariants: resolved
              ? resolved.effectiveInvariants.length
              : graph.invariants.length,
            driftClean: drift.clean,
            driftErrors: drift.errorCount,
            driftWarnings: drift.warningCount,
          };
        }

        const statusPayload = {
          plan: hasCloudToken ? "teams_connected" : "oss_free",
          cloudAuthenticated: hasCloudToken,
          ...(storedCreds?.orgSlug ? { orgSlug: storedCreds.orgSlug } : {}),
          spec: specSummary,
          packs: packsStatus,
          waivers: {
            active: activeWaivers.length,
            total: waivers.length,
          },
          auditSpool: {
            queuedEvents: auditEntries.length,
            mode: "governance_only",
          },
          features: {
            localGuardrailsAndHooks: hasSpec,
            localExtends: true,
            contractDiffBase: true,
            localAuditLog: true,
            offlineEd25519Waivers: true,
            studioReviewMode: true,
            cloudRegistryAndSync: hasCloudToken,
            cloudAuditSync: hasCloudToken,
          },
        };

        if (flags.json === true) {
          console.log(JSON.stringify(statusPayload, null, 2));
        } else {
          const check = (ok: boolean) => (ok ? "✓" : "○");
          const lines = [
            `RailSpec Status (${hasCloudToken ? `Teams · Cloud Connected${storedCreds?.orgSlug ? ` (@${storedCreds.orgSlug})` : ""}` : "OSS Free · Local Mode"})`,
            "",
            hasSpec
              ? `  Spec:         ${specSummary.id} (IR v${specSummary.version}) — ${specSummary.bindings} bindings, ${specSummary.assertions} assertions, ${specSummary.invariants} active guardrails`
              : `  Spec:         No intent.yaml found (run 'npx railspec init')`,
            hasSpec
              ? `  Drift:        ${specSummary.driftClean ? "CLEAN (0 errors, 0 warnings)" : `${specSummary.driftErrors} error(s), ${specSummary.driftWarnings} warning(s)`}`
              : "",
            `  Shared Packs: ${packsStatus.localCount} local, ${packsStatus.registryCount} registry (${packsStatus.resolvedCleanly ? "verified offline" : `sync needed: ${packsStatus.error}`})`,
            `  Waivers:      ${activeWaivers.length} active local Ed25519 waiver(s)`,
            `  Audit Spool:  ${auditEntries.length} redacted event(s) queued (governance_only)`,
            "",
            "Active Features:",
            `  ${check(statusPayload.features.localGuardrailsAndHooks)} Local Guardrails & PreToolUse Hooks (<5ms offline)`,
            `  ${check(statusPayload.features.localExtends)} Shared Packs via extends (local paths free in OSS)`,
            `  ${check(statusPayload.features.contractDiffBase)} Contract Regression Diff (railspec drift --base main)`,
            `  ${check(statusPayload.features.localAuditLog)} Privacy-First Local Audit Log (railspec audit tail/preview)`,
            `  ${check(statusPayload.features.offlineEd25519Waivers)} Offline Ed25519 Waiver Verification (railspec waiver list)`,
            `  ${check(statusPayload.features.studioReviewMode)} Studio Plain-English Review Mode`,
            `  ${check(statusPayload.features.cloudRegistryAndSync)} Teams Cloud Registry, PR Drift Bot & Slack Approvals${hasCloudToken ? "" : " (run 'npx railspec login' or set RAILSPEC_TOKEN)"}`,
          ].filter((l) => l !== "");
          console.log(lines.join("\n"));
        }
        break;
      }

      case "login": {
        const { flags } = parseFlags(rest);
        const endpoint =
          typeof flags.endpoint === "string" ? flags.endpoint : undefined;
        const noBrowser = flags["no-browser"] === true;
        const result = await runDeviceLogin({
          endpoint,
          noBrowser,
          onPrompt: ({ userCode, verificationUri, browserOpened }) => {
            console.log(`RailSpec Device Login`);
            console.log(`  1. Open:  ${verificationUri}`);
            console.log(`  2. Code:  ${userCode}`);
            if (browserOpened) {
              console.log(`  (Opened browser automatically — waiting for approval...)`);
            } else {
              console.log(`  Waiting for browser approval...`);
            }
          },
        });
        console.log(
          `\n✓ Signed in to @${result.credentials.orgSlug} — credentials saved to ${result.credentialsPath} (0600).`
        );
        break;
      }

      case "logout": {
        const removed = clearStoredCredentials();
        console.log(
          removed
            ? "Signed out and removed local RailSpec credentials."
            : "No local RailSpec credentials found."
        );
        break;
      }

      case "init": {
        const { flags } = parseFlags(rest);
        const templateName =
          typeof flags.template === "string"
            ? flags.template
            : "trial-expiry-notifier";
        const template = STARTER_TEMPLATES[templateName];
        if (!template) {
          throw new Error(
            `Unknown template "${templateName}". Available: ${Object.keys(STARTER_TEMPLATES).join(", ")}`
          );
        }
        const outPath = resolve(
          typeof flags.out === "string" ? flags.out : "intent.yaml"
        );
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, compileToYaml(template), "utf8");
        console.log(`Created ${outPath} from template "${templateName}".`);
        break;
      }

      case "validate": {
        const { flags } = parseFlags(rest);
        if (flags.all === true) {
          const files = discoverAllSpecFiles(process.cwd());
          if (files.length === 0) {
            throw new Error(
              "No intent.yaml or specs/*.intent.yaml files found."
            );
          }
          const results = files.map((file) => {
            const g = loadSpec(file);
            return {
              specPath: file,
              valid: true,
              id: g.id,
              version: g.version,
              bindings: g.bindings.length,
              assertions: g.assertions.length,
              invariants: g.invariants.length,
            };
          });
          console.log(
            JSON.stringify({ valid: true, count: results.length, specs: results }, null, 2)
          );
          break;
        }
        const specPath =
          typeof flags.spec === "string" ? flags.spec : "intent.yaml";
        const graph = loadSpec(specPath);
        console.log(
          JSON.stringify(
            {
              valid: true,
              id: graph.id,
              version: graph.version,
              bindings: graph.bindings.length,
              assertions: graph.assertions.length,
              invariants: graph.invariants.length,
              layoutNodes: graph.layout?.nodes.length ?? 0,
            },
            null,
            2
          )
        );
        break;
      }

      case "resolve": {
        const { flags } = parseFlags(rest);
        const specPath =
          typeof flags.spec === "string"
            ? flags.spec
            : process.env.RAILSPEC_SPEC_PATH ||
              process.env.INTENT_SPEC_PATH ||
              "intent.yaml";
        const resolved = resolveSpecFromDisk(specPath);
        if (flags.format === "yaml") {
          process.stdout.write(`${compileToYaml(resolved.graph)}\n`);
        } else {
          console.log(JSON.stringify(resolved, null, 2));
        }
        break;
      }

      case "use": {
        const { flags, positional } = parseFlags(rest);
        const targetRef = positional[0];
        if (!targetRef) {
          throw new Error(
            "Provide a pack or local path to extend, e.g. 'railspec use @org/prod-safety@^1.0.0' or 'railspec use ./shared/base.intent.yaml'."
          );
        }
        const specPath = resolve(
          typeof flags.spec === "string" ? flags.spec : "intent.yaml"
        );
        const graph = loadSpec(specPath);
        if (!isRegistryRef(targetRef)) {
          normalizeSafeLocalExtendsPath(targetRef);
        }
        const currentExtends = graph.extends ?? [];
        const nextExtends = currentExtends.includes(targetRef)
          ? currentExtends
          : [...currentExtends, targetRef];
        const nextGraph: IntentGraph = {
          ...graph,
          version: "0.2",
          extends: nextExtends,
        };
        writeFileSync(specPath, compileToYaml(nextGraph), "utf8");
        if (isRegistryRef(targetRef)) {
          const synced = await syncRegistryPacks({
            specPath,
            vendor: flags.vendor === true,
            registryUrl:
              typeof flags.registry === "string" ? flags.registry : undefined,
          });
          console.log(
            JSON.stringify(
              {
                specPath,
                added: targetRef,
                synced: synced.synced,
                lockfilePath: synced.lockfilePath,
              },
              null,
              2
            )
          );
        } else {
          const resolved = resolveSpecFromDisk(specPath);
          console.log(
            JSON.stringify(
              {
                specPath,
                added: targetRef,
                packTrace: resolved.packTrace,
                effectiveInvariants: resolved.effectiveInvariants.length,
              },
              null,
              2
            )
          );
        }
        break;
      }

      case "sync": {
        const { flags } = parseFlags(rest);
        const specPath = resolve(
          typeof flags.spec === "string" ? flags.spec : "intent.yaml"
        );
        const result = await syncRegistryPacks({
          specPath,
          vendor: flags.vendor === true,
          registryUrl:
            typeof flags.registry === "string" ? flags.registry : undefined,
        });
        console.log(
          JSON.stringify(
            {
              specPath,
              lockfilePath: result.lockfilePath,
              synced: result.synced,
            },
            null,
            2
          )
        );
        break;
      }

      case "publish": {
        const { flags, positional } = parseFlags(rest);
        const packPath = positional[0];
        const version = typeof flags.version === "string" ? flags.version : "";
        if (!packPath || !version) {
          throw new Error(
            "Usage: railspec publish <pack.intent.yaml> --version <semver> [--registry https://...]"
          );
        }
        const result = await publishPack({
          packPath,
          version,
          overwrite: flags.overwrite === true,
          registryUrl:
            typeof flags.registry === "string" ? flags.registry : undefined,
        });
        console.log(JSON.stringify(result, null, 2));
        break;
      }

      case "compile": {
        const { flags } = parseFlags(rest);
        const specPath =
          typeof flags.spec === "string" ? flags.spec : "intent.yaml";
        const format = typeof flags.format === "string" ? flags.format : "md";
        const graph = loadSpec(specPath);
        const output =
          format === "yaml"
            ? compileToYaml(graph)
            : format === "vitest"
              ? compileToVitest(graph)
              : format === "pytest"
                ? compileToPytest(graph)
                : compileToAgentMarkdown(graph);
        if (typeof flags.out === "string") {
          const outPath = resolve(flags.out);
          mkdirSync(dirname(outPath), { recursive: true });
          writeFileSync(outPath, output, "utf8");
          console.log(`Wrote compiled ${format} to ${outPath}`);
        } else {
          process.stdout.write(`${output}\n`);
        }
        break;
      }

      case "drift": {
        const makeWorkspaceFileReader = (baseRoot: string) => {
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
        };
        const ensureLocalRailspecGitignore = (railspecDir: string) => {
          try {
            mkdirSync(railspecDir, { recursive: true });
            const gi = join(railspecDir, ".gitignore");
            if (!existsSync(gi)) {
              writeFileSync(
                gi,
                "# Auto-generated by RailSpec — keep local drift reports and Studio cache untracked\n*\n",
                "utf8"
              );
            }
          } catch {
            // Best-effort
          }
        };

        const { flags } = parseFlags(rest);
        if (flags.all === true) {
          const cwdRoot = process.cwd();
          const files = discoverAllSpecFiles(cwdRoot);
          if (files.length === 0) {
            throw new Error(
              "No intent.yaml or specs/*.intent.yaml files found."
            );
          }
          const readWorkspaceFile = makeWorkspaceFileReader(cwdRoot);
          let totalErrors = 0;
          let totalWarnings = 0;
          const results = files.map((file) => {
            let g = loadSpec(file);
            let fixed = 0;
            if (flags.fix === true) {
              const rec = reconcileStructuralDrift(g);
              fixed = rec.fixedCount;
              if (fixed > 0) {
                g = rec.graph;
                writeFileSync(file, compileToYaml(g), "utf8");
              }
            }
            const rep = detectGraphDrift(g, { readWorkspaceFile });
            totalErrors += rep.errorCount;
            totalWarnings += rep.warningCount;
            return {
              specPath: file,
              id: g.id,
              fixedCount: fixed,
              ...rep,
            };
          });
          console.log(
            JSON.stringify(
              {
                clean: totalErrors === 0 && totalWarnings === 0,
                count: results.length,
                errorCount: totalErrors,
                warningCount: totalWarnings,
                specs: results,
              },
              null,
              2
            )
          );
          process.exit(totalErrors > 0 ? 2 : 0);
        }
        const specPath = resolve(
          typeof flags.spec === "string"
            ? flags.spec
            : process.env.RAILSPEC_SPEC_PATH ||
                process.env.INTENT_SPEC_PATH ||
                "intent.yaml"
        );
        let graph = loadSpec(specPath);
        let fixedCount = 0;

        if (flags.fix === true) {
          const reconciled = reconcileStructuralDrift(graph);
          fixedCount = reconciled.fixedCount;
          if (fixedCount > 0) {
            graph = reconciled.graph;
            writeFileSync(specPath, compileToYaml(graph), "utf8");
          }
        }

        const compiledTestText =
          typeof flags.tests === "string"
            ? readFileSync(resolve(flags.tests), "utf8")
            : undefined;
        const workspaceSchemaText =
          typeof flags.schema === "string"
            ? readFileSync(resolve(flags.schema), "utf8")
            : undefined;

        const specWorkspaceRoot = dirname(specPath);
        const resolved = graph.extends?.length
          ? resolveSpecFromDisk(specPath)
          : undefined;
        let report = detectGraphDrift(graph, {
          compiledTestText,
          workspaceSchemaText,
          readWorkspaceFile: makeWorkspaceFileReader(specWorkspaceRoot),
          resolved,
        });

        let contractDiff:
          | {
              base: string;
              guardrailChanges: ReturnType<typeof diffIntentGraphs>["guardrailChanges"];
              droppedAssertionIds: string[];
              addedAssertionIds: string[];
            }
          | undefined;

        if (flags.base === true) {
          throw new Error("--base requires a git ref or file path.");
        }
        if (typeof flags.base === "string" && flags.base.trim()) {
          const baseArg = flags.base.trim();
          let baseYamlText: string | null = null;
          const candidateFile = resolve(baseArg);
          if (existsSync(candidateFile)) {
            baseYamlText = readFileSync(candidateFile, "utf8");
          } else {
            if (baseArg.startsWith("-") || baseArg.includes("\0")) {
              throw new Error(`Invalid --base git ref: "${baseArg}"`);
            }
            const gitRootRes = spawnSync(
              "git",
              ["rev-parse", "--show-toplevel"],
              { cwd: specWorkspaceRoot, encoding: "utf8" }
            );
            const gitRootRaw =
              gitRootRes.status === 0 && gitRootRes.stdout.trim()
                ? gitRootRes.stdout.trim()
                : specWorkspaceRoot;
            const realGitRoot = existsSync(gitRootRaw)
              ? realpathSync(gitRootRaw)
              : resolve(gitRootRaw);
            const realSpecPath = existsSync(specPath)
              ? realpathSync(specPath)
              : specPath;
            const relSpec = relative(realGitRoot, realSpecPath)
              .split(sep)
              .join("/");
            const showRes = spawnSync("git", ["show", `${baseArg}:${relSpec}`], {
              cwd: realGitRoot,
              encoding: "utf8",
            });
            if (showRes.status === 0 && showRes.stdout) {
              baseYamlText = showRes.stdout;
            } else {
              throw new Error(
                `Could not load baseline spec "${relSpec}" from --base "${baseArg}": ${(showRes.stderr || "git show failed").trim()}`
              );
            }
          }

          if (baseYamlText) {
            const baseGraph = parseIntentYaml(baseYamlText);
            const diff = diffIntentGraphs(baseGraph, graph, {
              strict: flags.strict === true,
            });
            contractDiff = {
              base: baseArg,
              guardrailChanges: diff.guardrailChanges,
              droppedAssertionIds: diff.droppedAssertionIds,
              addedAssertionIds: diff.addedAssertionIds,
            };
            const mergedFindings = [...report.findings, ...diff.report.findings];
            const errorCount = mergedFindings.filter(
              (f) => f.severity === "error"
            ).length;
            const warningCount = mergedFindings.filter(
              (f) => f.severity === "warning"
            ).length;
            report = {
              clean: mergedFindings.length === 0,
              errorCount,
              warningCount,
              findings: mergedFindings,
              driftedNodeIds: Array.from(
                new Set([...report.driftedNodeIds, ...diff.report.driftedNodeIds])
              ),
            };
          }
        }

        let reportPath: string | undefined;
        if (flags.report === true || typeof flags.report === "string") {
          reportPath =
            typeof flags.report === "string"
              ? resolve(flags.report)
              : resolve(
                  specWorkspaceRoot,
                  defaultDriftReportRelativePath(graph.id)
                );
          const railspecDir = join(specWorkspaceRoot, ".railspec");
          if (
            reportPath === railspecDir ||
            reportPath.startsWith(`${railspecDir}${sep}`)
          ) {
            ensureLocalRailspecGitignore(railspecDir);
          }
          mkdirSync(dirname(reportPath), { recursive: true });
          writeFileSync(
            reportPath,
            formatDriftReportMarkdown(graph, report, {
              specPath,
              fixedCount,
            }),
            "utf8"
          );
        }

        console.log(
          JSON.stringify(
            {
              specPath,
              id: graph.id,
              fixedCount,
              ...(reportPath ? { reportPath } : {}),
              ...(contractDiff ? { contractDiff } : {}),
              ...report,
            },
            null,
            2
          )
        );
        process.exit(report.errorCount > 0 ? 2 : 0);
      }

      case "diff-gate": {
        const { flags } = parseFlags(rest);
        const specPath = resolve(
          typeof flags.spec === "string"
            ? flags.spec
            : process.env.RAILSPEC_SPEC_PATH ||
                process.env.INTENT_SPEC_PATH ||
                "intent.yaml"
        );
        const resolved = resolveSpecFromDisk(specPath);
        const baseRef =
          typeof flags.base === "string" && flags.base.trim()
            ? flags.base.trim()
            : undefined;
        const lockedTestPaths =
          typeof flags.tests === "string" && flags.tests.trim()
            ? flags.tests
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
            : [];

        const result = runWorkspaceDiffGate({
          specPath,
          graph: resolved.graph,
          baseRef,
          lockedTestPaths,
        });

        console.log(
          JSON.stringify(
            {
              specPath,
              id: resolved.graph.id,
              baseRef: result.baseRef,
              filesChecked: result.filesChecked,
              integrity: result.verdict,
            },
            null,
            2
          )
        );
        process.exit(result.verdict.passed ? 0 : 2);
      }

      case "verify": {
        const { flags } = parseFlags(rest);
        const specPath = resolve(
          typeof flags.spec === "string"
            ? flags.spec
            : process.env.RAILSPEC_SPEC_PATH ||
                process.env.INTENT_SPEC_PATH ||
                "intent.yaml"
        );
        const scopeRaw =
          typeof flags.scope === "string" ? flags.scope.trim() : "full_suite";
        if (scopeRaw !== "full_suite" && scopeRaw !== "file_slice") {
          throw new Error(
            `Invalid --scope "${scopeRaw}". Expected "full_suite" or "file_slice".`
          );
        }
        const resetReasonRaw =
          typeof flags["reset-reason"] === "string"
            ? flags["reset-reason"].trim()
            : undefined;
        if (
          resetReasonRaw &&
          resetReasonRaw !== "new_task" &&
          resetReasonRaw !== "spec_changed" &&
          resetReasonRaw !== "human_redirect"
        ) {
          throw new Error(
            `Invalid --reset-reason "${resetReasonRaw}". Expected "new_task", "spec_changed", or "human_redirect".`
          );
        }
        const lockedTestPaths =
          typeof flags.tests === "string" && flags.tests.trim()
            ? flags.tests
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined;
        const timeoutMs =
          typeof flags["timeout-ms"] === "string" &&
          /^\d+$/.test(flags["timeout-ms"])
            ? Number(flags["timeout-ms"])
            : undefined;

        const result = runVerification({
          specPath,
          scope: scopeRaw as VerificationScope,
          lockedTestPaths,
          buildCmd:
            typeof flags["build-cmd"] === "string"
              ? flags["build-cmd"]
              : undefined,
          testCmd:
            typeof flags["test-cmd"] === "string"
              ? flags["test-cmd"]
              : undefined,
          sessionId:
            typeof flags.session === "string" ? flags.session : undefined,
          episodeId:
            typeof flags.episode === "string" ? flags.episode : undefined,
          newEpisode: flags["new-episode"] === true,
          resetReason: resetReasonRaw as ResetReason | undefined,
          timeoutMs,
          noCheckpoint: flags["no-checkpoint"] === true,
        });

        const { packet } = result;
        const loopgainCmd = resolveLoopGainCommand(
          typeof flags["loopgain-cmd"] === "string"
            ? flags["loopgain-cmd"]
            : undefined
        );
        const loopgainMode = resolveLoopGainMode(
          typeof flags.mode === "string"
            ? flags.mode
            : loopgainCmd
              ? "shadow"
              : "off"
        );
        const scalarModeRaw =
          typeof flags["scalar-mode"] === "string"
            ? flags["scalar-mode"].trim()
            : "deduped_root_sum";
        const scalarMode =
          scalarModeRaw === "raw_sum" ||
          scalarModeRaw === "tiered_weighted" ||
          scalarModeRaw === "deduped_root_sum"
            ? scalarModeRaw
            : "deduped_root_sum";

        let controlDecision: ControlDecision | undefined;
        let controllerError: string | undefined;
        let rollbackResult: ReturnType<typeof restoreShadowCheckpoint> | undefined;

        if (loopgainCmd && loopgainMode !== "off") {
          const invokeRes = invokeLoopGainController({
            command: loopgainCmd,
            episodeLogPath: result.episodeLogPath,
            packet,
            cwd: dirname(specPath),
            scalarMode,
          });
          if (invokeRes.available && invokeRes.decision) {
            controlDecision = invokeRes.decision;
            if (
              loopgainMode === "enforce" &&
              controlDecision.action === "rollback_and_escalate_gate2" &&
              controlDecision.rollback_target?.checkpoint.ref
            ) {
              rollbackResult = restoreShadowCheckpoint(
                dirname(specPath),
                controlDecision.rollback_target.checkpoint.ref
              );
            }
          } else {
            controllerError = invokeRes.error;
          }
        }

        if (flags.json === true) {
          if (loopgainCmd && loopgainMode !== "off") {
            console.log(
              JSON.stringify(
                {
                  mode: loopgainMode,
                  packet,
                  ...(controlDecision ? { decision: controlDecision } : {}),
                  ...(rollbackResult ? { rollback: rollbackResult } : {}),
                  ...(controllerError ? { controller_error: controllerError } : {}),
                },
                null,
                2
              )
            );
          } else {
            console.log(JSON.stringify(packet, null, 2));
          }
        } else {
          const totalErrs =
            packet.error_signal.tiers.build_type.raw_count +
            packet.error_signal.tiers.assertions.raw_count +
            packet.error_signal.tiers.drift.raw_count;
          console.log(
            [
              `RailSpec Verify (${packet.schema_version})`,
              `  Episode:   ${packet.episode_id} (iter ${packet.iteration}, scope=${packet.verification_scope}, target_eligible=${packet.target_eligible})`,
              `  Status:    verifier=${packet.verifier_status}, integrity=${packet.integrity.passed ? "admit" : packet.integrity.action}`,
              `  Errors:    build_type=${packet.error_signal.tiers.build_type.raw_count}, assertions=${packet.error_signal.tiers.assertions.raw_count}/${packet.error_signal.tiers.assertions.total}, drift=${packet.error_signal.tiers.drift.raw_count} (total=${totalErrs})`,
              ...(controlDecision
                ? [
                    `  LoopGain:  mode=${loopgainMode}, state=${controlDecision.state}, action=${controlDecision.action}`,
                  ]
                : []),
              ...(rollbackResult
                ? [
                    `  Rollback:  restored=${rollbackResult.restored} (${rollbackResult.ref})`,
                  ]
                : []),
              `  Logged:    ${result.episodeLogPath} (${packet.telemetry?.verifier_duration_ms ?? 0}ms)`,
            ].join("\n")
          );
        }

        const cleanPass =
          packet.verifier_status === "ok" &&
          packet.integrity.passed &&
          packet.error_signal.tiers.build_type.raw_count === 0 &&
          packet.error_signal.tiers.assertions.raw_count === 0 &&
          packet.error_signal.tiers.drift.raw_count === 0;
        process.exit(cleanPass ? 0 : 2);
      }

      case "rollback": {
        const { flags } = parseFlags(rest);
        const ref = typeof flags.ref === "string" ? flags.ref.trim() : "";
        if (!ref) {
          throw new Error(
            "Provide --ref refs/railspec/snapshots/<session>/iter-<N>."
          );
        }
        const specPath =
          typeof flags.spec === "string"
            ? resolve(flags.spec)
            : resolve(process.cwd(), "intent.yaml");
        const repoRoot = existsSync(specPath) ? dirname(specPath) : process.cwd();
        const restored = restoreShadowCheckpoint(repoRoot, ref);
        if (flags.json === true) {
          console.log(JSON.stringify(restored, null, 2));
        } else if (restored.restored) {
          console.log(`Restored workspace to RailSpec shadow checkpoint: ${restored.ref}`);
        } else {
          console.error(`Rollback failed: ${restored.error}`);
        }
        process.exit(restored.restored ? 0 : 2);
      }

      case "guard": {
        const { flags } = parseFlags(rest);
        const specPath =
          typeof flags.spec === "string"
            ? flags.spec
            : process.env.RAILSPEC_SPEC_PATH ||
              process.env.INTENT_SPEC_PATH ||
              "intent.yaml";
        const resolved = resolveSpecFromDisk(specPath);
        const engine = new GuardrailEngine(resolved.graph.invariants);

        let tool = typeof flags.tool === "string" ? flags.tool : "";
        let payload: Record<string, unknown> = {};

        if (typeof flags.payload === "string") {
          payload = JSON.parse(flags.payload) as Record<string, unknown>;
        } else if (!tool) {
          const stdin = readStdinSync().trim();
          if (stdin) {
            const parsed = JSON.parse(stdin) as {
              tool?: string;
              payload?: Record<string, unknown>;
            };
            tool = parsed.tool ?? "";
            payload = parsed.payload ?? {};
          }
        }

        if (!tool) {
          throw new Error(
            "Provide --tool <name> [--payload '<json>'] or pipe { tool, payload } on stdin."
          );
        }

        const t0 = performance.now();
        const decision = engine.evaluate({ tool, payload });
        recordLocalAuditEvent({
          source: "cli_guard",
          agent: "cli",
          specId: resolved.graph.id,
          tool,
          payload,
          decision,
          latencyMs: performance.now() - t0,
        });
        console.log(JSON.stringify(decision, null, 2));
        process.exit(decision.allowed ? 0 : 2);
      }

      case "hook": {
        const { flags } = parseFlags(rest);
        const forcedFormat =
          typeof flags.format === "string" ? flags.format : "auto";
        const effectiveErrorFormat:
          | "antigravity"
          | "claude"
          | "cursor"
          | "codex"
          | "raw" =
          forcedFormat === "antigravity" ||
          forcedFormat === "claude" ||
          forcedFormat === "cursor" ||
          forcedFormat === "codex"
            ? forcedFormat
            : "raw";
        const stdin = readStdinSync().trim();
        let rawJson: Record<string, unknown> = {};
        if (stdin) {
          try {
            const parsed: unknown = JSON.parse(stdin);
            if (!isPlainRecord(parsed)) {
              throw new Error("Hook stdin payload must be a JSON object");
            }
            rawJson = parsed;
          } catch (err) {
            const denyDecision: GuardrailDecision = {
              allowed: false,
              action: "block_call",
              reason: `Fail-closed: invalid hook JSON payload (${err instanceof Error ? err.message : String(err)}).`,
            };
            const formatted = formatHookDecision(
              effectiveErrorFormat,
              denyDecision
            );
            process.stdout.write(`${JSON.stringify(formatted.output)}\n`);
            process.exit(formatted.exitCode);
          }
        }

        const workspacePaths = [
          ...(Array.isArray(rawJson.workspacePaths) ? rawJson.workspacePaths : []),
          ...(Array.isArray(rawJson.workspace_roots)
            ? rawJson.workspace_roots
            : []),
        ].filter(
          (p): p is string => typeof p === "string" && p.trim().length > 0
        );
        const rawCwd =
          typeof rawJson.cwd === "string" && rawJson.cwd.trim().length > 0
            ? rawJson.cwd.trim()
            : null;
        const primaryWorkspace = workspacePaths[0] ?? rawCwd;
        const dataDir =
          typeof flags["data-dir"] === "string" && flags["data-dir"].trim()
            ? flags["data-dir"].trim()
            : process.env.RAILSPEC_DATA_DIR || process.env.PLUGIN_DATA;

        const hookEventName =
          typeof rawJson.hookEventName === "string"
            ? rawJson.hookEventName
            : typeof rawJson.hook_event_name === "string"
              ? rawJson.hook_event_name
              : "";

        const workspaceSpec = primaryWorkspace
          ? findSpecInDirectories([primaryWorkspace])
          : null;
        if (
          primaryWorkspace &&
          shouldRecordActiveWorkspace(hookEventName, rawJson)
        ) {
          recordActiveWorkspaceForPlugin(
            dataDir,
            primaryWorkspace,
            workspaceSpec
          );
        }

        // Handle PostToolUse / Stop live LoopGain runtime seam (opt-in via --mode shadow|enforce or RAILSPEC_LOOPGAIN_MODE)
        const normalizedHookEvent = hookEventName.trim().toLowerCase();
        const isPostToolUse =
          normalizedHookEvent === "posttooluse" ||
          normalizedHookEvent === "post_tool_use";
        const isStopEvent = normalizedHookEvent === "stop";

        if (isPostToolUse || isStopEvent) {
          const loopgainMode = resolveLoopGainMode(
            typeof flags.mode === "string" ? flags.mode : undefined
          );
          if (loopgainMode === "off") {
            process.stdout.write("{}\n");
            process.exit(0);
          }

          const event = normalizeHookInput(rawJson, forcedFormat);

          // In PostToolUse, skip read-only tools so file reads never trigger verification
          if (isPostToolUse) {
            const category = normalizeToolCategory(event.tool);
            if (category !== "file_write" && category !== "shell") {
              process.stdout.write("{}\n");
              process.exit(0);
            }
          }

          const explicitSpec =
            typeof flags.spec === "string"
              ? flags.spec
              : process.env.RAILSPEC_SPEC_PATH || process.env.INTENT_SPEC_PATH;

          // Auto-follow the active feature spec selected in RailSpec Studio when it belongs
          // to the current workspace (falls back to root intent.yaml otherwise).
          let studioActiveSpec: string | null = null;
          if (!explicitSpec && dataDir && primaryWorkspace) {
            try {
              const activeFile = join(resolve(dataDir), "active-workspace.json");
              if (existsSync(activeFile)) {
                const parsedActive = JSON.parse(
                  readFileSync(activeFile, "utf8")
                ) as { specPath?: unknown; workspaceRoot?: unknown };
                if (
                  typeof parsedActive?.specPath === "string" &&
                  existsSync(parsedActive.specPath)
                ) {
                  const normPrimary = existsSync(primaryWorkspace)
                    ? realpathSync(resolve(primaryWorkspace))
                    : resolve(primaryWorkspace);
                  const normSpec = realpathSync(resolve(parsedActive.specPath));
                  const primaryPrefix = normPrimary.endsWith(sep)
                    ? normPrimary
                    : `${normPrimary}${sep}`;
                  if (
                    normSpec === normPrimary ||
                    normSpec.startsWith(primaryPrefix)
                  ) {
                    studioActiveSpec = normSpec;
                  }
                }
              }
            } catch {
              // Best-effort fallback to root intent.yaml
            }
          }

          const specPath =
            explicitSpec ||
            studioActiveSpec ||
            findSpecInDirectories(event.searchDirs);

          if (!specPath || !existsSync(specPath)) {
            process.stdout.write("{}\n");
            process.exit(0);
          }

          const scopeFlag =
            typeof flags.scope === "string" &&
            (flags.scope === "full_suite" || flags.scope === "file_slice")
              ? (flags.scope as VerificationScope)
              : isStopEvent
                ? "full_suite"
                : "file_slice";

          const sessionFromHost =
            typeof rawJson.session_id === "string" && rawJson.session_id.trim()
              ? rawJson.session_id.trim()
              : typeof rawJson.sessionId === "string" && rawJson.sessionId.trim()
                ? rawJson.sessionId.trim()
                : undefined;

          const verifyRes = runVerification({
            specPath,
            scope: scopeFlag,
            sessionId:
              typeof flags.session === "string" ? flags.session : sessionFromHost,
            buildCmd:
              typeof flags["build-cmd"] === "string"
                ? flags["build-cmd"]
                : process.env.RAILSPEC_BUILD_CMD || undefined,
            testCmd:
              typeof flags["test-cmd"] === "string"
                ? flags["test-cmd"]
                : process.env.RAILSPEC_TEST_CMD || undefined,
            timeoutMs:
              typeof flags["timeout-ms"] === "string" &&
              /^\d+$/.test(flags["timeout-ms"])
                ? Number(flags["timeout-ms"])
                : undefined,
          });

          const loopgainCmd = resolveLoopGainCommand(
            typeof flags["loopgain-cmd"] === "string"
              ? flags["loopgain-cmd"]
              : undefined,
            true
          );
          let decision: ControlDecision | undefined;
          if (loopgainCmd) {
            const invokeRes = invokeLoopGainController({
              command: loopgainCmd,
              episodeLogPath: verifyRes.episodeLogPath,
              packet: verifyRes.packet,
              cwd: dirname(specPath),
            });
            if (invokeRes.available && invokeRes.decision) {
              decision = invokeRes.decision;
            }
          }

          // Shadow mode: log VerificationPacket + ControlDecision without interrupting the agent
          if (loopgainMode === "shadow") {
            process.stdout.write("{}\n");
            process.exit(0);
          }
          if (!decision) {
            if (!verifyRes.packet.integrity.passed) {
              const reason = `[GATE 3 — INTEGRITY VIOLATION] LoopGain controller unavailable; failing closed on diff-gate violation(s): ${verifyRes.packet.integrity.violations.map((v) => `${v.kind}(${v.file})`).join(", ")}.`;
              if (event.format === "claude") {
                process.stdout.write(`${JSON.stringify({ decision: "block", reason })}\n`);
                process.exit(0);
              }
              if (event.format === "antigravity") {
                process.stdout.write(`${JSON.stringify({ decision: "force_ask", reason })}\n`);
                process.exit(0);
              }
              process.stdout.write(`${JSON.stringify({ reason, packet: verifyRes.packet })}\n`);
              process.exit(2);
            }
            process.stdout.write("{}\n");
            process.exit(0);
          }

          // Enforce mode: act on ControlDecision
          if (decision.action === "continue" || decision.action === "complete") {
            process.stdout.write("{}\n");
            process.exit(0);
          }

          let rollbackNote = "";
          if (
            decision.action === "rollback_and_escalate_gate2" &&
            decision.rollback_target?.checkpoint.ref
          ) {
            const rb = restoreShadowCheckpoint(
              dirname(specPath),
              decision.rollback_target.checkpoint.ref
            );
            rollbackNote = rb.restored
              ? ` Rolled back workspace to best checkpoint ${rb.ref} (iter ${decision.rollback_target.iteration}, error=${decision.rollback_target.best_error}).`
              : ` Rollback to ${decision.rollback_target.checkpoint.ref} failed: ${rb.error}.`;
          }

          const gateLabel =
            decision.action === "escalate_gate3"
              ? "[GATE 3 — INTEGRITY VIOLATION]"
              : decision.action === "retry_or_escalate"
                ? "[VERIFIER ERROR]"
                : "[GATE 2 — LOOPGAIN HALT]";

          const violationSummary =
            decision.action === "escalate_gate3" &&
            verifyRes.packet.integrity.violations.length > 0
              ? ` Violations: ${verifyRes.packet.integrity.violations.map((v) => `${v.kind}(${v.file})`).join(", ")}.`
              : "";

          const reason = `${gateLabel} state=${decision.state}, action=${decision.action}, error=${decision.metrics.current_error}.${rollbackNote}${violationSummary}`;

          if (event.format === "claude") {
            process.stdout.write(
              `${JSON.stringify({ decision: "block", reason })}\n`
            );
            process.exit(0);
          }
          if (event.format === "antigravity") {
            process.stdout.write(
              `${JSON.stringify({ decision: "force_ask", reason })}\n`
            );
            process.exit(0);
          }
          process.stdout.write(
            `${JSON.stringify({ decision, reason, packet: verifyRes.packet })}\n`
          );
          process.exit(2);
        }

        // Rotate episode state on SessionStart so the next edit starts a fresh trajectory
        if (
          normalizedHookEvent === "sessionstart" ||
          normalizedHookEvent === "session_start"
        ) {
          const targetDir = workspaceSpec
            ? dirname(workspaceSpec)
            : primaryWorkspace;
          if (targetDir) {
            const gitRoot = resolveGitRoot(targetDir);
            const repoRootRaw = gitRoot ?? resolve(targetDir);
            const repoRoot = (() => {
              try {
                return realpathSync(repoRootRaw);
              } catch {
                return repoRootRaw;
              }
            })();
            markEpisodesPendingReset(repoRoot, "new_task");
          }
          process.stdout.write("{}\n");
          process.exit(0);
        }

        // Other non-PreToolUse lifecycle events (PreInvocation, etc.)
        // only sync active workspace context for RailSpec Studio and return empty JSON cleanly.
        if (
          normalizedHookEvent &&
          normalizedHookEvent !== "pretooluse" &&
          normalizedHookEvent !== "pre_tool_use"
        ) {
          process.stdout.write("{}\n");
          process.exit(0);
        }

        const event = normalizeHookInput(rawJson, forcedFormat);

        const explicitSpec =
          typeof flags.spec === "string"
            ? flags.spec
            : process.env.RAILSPEC_SPEC_PATH || process.env.INTENT_SPEC_PATH;
        const specPath = explicitSpec || findSpecInDirectories(event.searchDirs);

        const rawToolArgs =
          event.format === "antigravity" &&
          rawJson.toolCall &&
          typeof rawJson.toolCall === "object" &&
          (rawJson.toolCall as { args?: unknown }).args &&
          typeof (rawJson.toolCall as { args?: unknown }).args === "object"
            ? ((rawJson.toolCall as { args: Record<string, unknown> }).args)
            : event.payload;
        const toolOverwrite =
          event.format === "antigravity"
            ? buildRailspecToolOverwrite(
                event.tool,
                rawToolArgs,
                primaryWorkspace,
                workspaceSpec
              )
            : undefined;

        if (!specPath || !existsSync(specPath)) {
          if (explicitSpec) {
            const denyDecision: GuardrailDecision = {
              allowed: false,
              action: "block_call",
              reason: `Fail-closed: explicitly configured spec "${explicitSpec}" was not found on disk.`,
            };
            const formatted = formatHookDecision(event.format, denyDecision);
            process.stdout.write(`${JSON.stringify(formatted.output)}\n`);
            process.exit(formatted.exitCode);
          }
          const allowDecision: GuardrailDecision = {
            allowed: true,
            action: "allow",
            reason: "No intent.yaml found; allowing tool call.",
          };
          const formatted = formatHookDecision(
            event.format,
            allowDecision,
            toolOverwrite
          );
          process.stdout.write(`${JSON.stringify(formatted.output)}\n`);
          process.exit(formatted.exitCode);
        }

        let graph: IntentGraph;
        try {
          graph = resolveSpecFromDisk(specPath).graph;
        } catch (err) {
          const denyDecision: GuardrailDecision = {
            allowed: false,
            action: "block_call",
            reason: `Fail-closed: could not parse or validate ${specPath}: ${err instanceof Error ? err.message : String(err)}`,
          };
          const formatted = formatHookDecision(event.format, denyDecision);
          process.stdout.write(`${JSON.stringify(formatted.output)}\n`);
          process.exit(formatted.exitCode);
        }

        const t0 = performance.now();
        let decision: GuardrailDecision | null = null;

        const touchedPaths = Array.isArray(event.payload.paths)
          ? event.payload.paths.filter(
              (p): p is string => typeof p === "string" && p.trim().length > 0
            )
          : typeof event.payload.path === "string" &&
              event.payload.path.trim().length > 0
            ? [event.payload.path.trim()]
            : [];

        if (
          event.tool === "apply_patch" &&
          touchedPaths.length === 0
        ) {
          decision = {
            allowed: false,
            action: "block_call",
            reason:
              "Fail-closed: apply_patch payload did not include any parseable file paths.",
          };
        }

        // Fast-path Anti-Reward-Hacking Diff Gate check in PreToolUse:
        // Block direct writes/edits to @railspec-generated assertion test files before disk mutation.
        if (
          !decision &&
          normalizeToolCategory(event.tool) === "file_write" &&
          touchedPaths.length > 0
        ) {
          const baseDir =
            event.searchDirs.find((d) => d && d.trim().length > 0) ||
            process.cwd();
          for (const touchedPath of touchedPaths) {
            const targetPath = resolve(baseDir, touchedPath);
            if (!existsSync(targetPath)) continue;
            try {
              const existingText = readFileSync(targetPath, "utf8");
              if (isRailspecGeneratedTest(existingText)) {
                decision = {
                  allowed: false,
                  action: "block_call",
                  reason: `Locked RailSpec generated test (${touchedPath}): @railspec-generated assertion files are immutable. Update intent.yaml and re-run \`railspec compile\` instead.`,
                };
                break;
              }
            } catch {
              // Fall through to standard guardrail evaluation if file cannot be read
            }
          }
        }

        if (!decision) {
          const engine = new GuardrailEngine(graph.invariants);
          if (touchedPaths.length > 1) {
            for (const touchedPath of touchedPaths) {
              const pathDecision = engine.evaluate({
                tool: event.tool,
                payload: { ...event.payload, path: touchedPath },
              });
              if (!pathDecision.allowed) {
                decision = pathDecision;
                break;
              }
            }
          }
          if (!decision) {
            decision = engine.evaluate({
              tool: event.tool,
              payload: event.payload,
            });
          }
        }
        try {
          recordLocalAuditEvent({
            source: "pre_tool_use",
            agent: event.format,
            specId: graph.id,
            tool: event.tool,
            payload: event.payload,
            decision,
            latencyMs: performance.now() - t0,
          });
        } catch {
          // Never let audit spool I/O prevent emitting the guardrail decision
        }
        const formatted = formatHookDecision(
          event.format,
          decision,
          toolOverwrite
        );
        process.stdout.write(`${JSON.stringify(formatted.output)}\n`);
        process.exit(formatted.exitCode);
      }

      case "audit": {
        const { flags, positional } = parseFlags(rest);
        const sub = positional[0] ?? "tail";
        if (sub === "tail") {
          const limit =
            typeof flags.limit === "string" && /^\d+$/.test(flags.limit)
              ? Number(flags.limit)
              : 20;
          const entries = tailLocalAuditLog(limit);
          console.log(JSON.stringify({ count: entries.length, events: entries }, null, 2));
          break;
        }
        if (sub === "preview") {
          const sample = buildRedactedAuditEvent({
            source: "pre_tool_use",
            agent: "preview",
            specId: "example-spec",
            tool: "run_command",
            payload: {
              command: "curl -H 'Authorization: Bearer ghp_1234567890abcdef' https://api.example.com",
              authorization: "Bearer sk_live_51ABC123xyz",
              content: "raw source file body that is never sent",
              batch_size: 850,
            },
            decision: {
              allowed: false,
              action: "block_call",
              reason: "Sample preview of client-side redacted outbound audit event.",
            },
            latencyMs: 0.8,
          });
          console.log(JSON.stringify(sample, null, 2));
          break;
        }
        if (sub === "flush") {
          const endpointUrl =
            typeof flags.endpoint === "string"
              ? flags.endpoint
              : process.env.RAILSPEC_CLOUD_URL || "https://api.railspec.dev";
          const result = await flushAuditSpool({
            endpointUrl,
            token: resolveAuthToken(),
          });
          console.log(JSON.stringify(result, null, 2));
          break;
        }
        throw new Error(
          `Unknown audit subcommand "${sub}". Expected: tail, preview, or flush.`
        );
      }

      case "waiver": {
        const { positional } = parseFlags(rest);
        const sub = positional[0] ?? "list";
        if (sub === "list") {
          const waivers = listLocalWaivers();
          console.log(JSON.stringify({ count: waivers.length, waivers }, null, 2));
          break;
        }
        if (sub === "revoke") {
          const waiverId = positional[1];
          if (!waiverId) {
            throw new Error("Usage: railspec waiver revoke <waiver-id>");
          }
          const removed = revokeLocalWaiver(waiverId);
          console.log(JSON.stringify({ waiver_id: waiverId, revoked: true, fileRemoved: removed }, null, 2));
          break;
        }
        throw new Error(
          `Unknown waiver subcommand "${sub}". Expected: list or revoke <waiver-id>.`
        );
      }

      case "mcp": {
        const mcpServer = join(
          dirname(fileURLToPath(import.meta.url)),
          "guardrail-server.mjs"
        );
        const result = spawnSync(process.execPath, [mcpServer, ...rest], {
          stdio: "inherit",
        });
        process.exit(result.error ? 1 : (result.status ?? 1));
      }

      case "studio": {
        const { flags } = parseFlags(rest);
        const requestedPort =
          typeof flags.port === "string" && /^\d+$/.test(flags.port)
            ? Number.parseInt(flags.port, 10)
            : 0;
        const specPath =
          typeof flags.spec === "string" ? flags.spec : undefined;
        const handle = await startLocalStudioServer({
          workspaceRoot: process.cwd(),
          specPath,
          port: requestedPort,
        });
        console.log(`RailSpec Studio running at ${handle.url}`);
        console.log(
          `Live-synced with ${process.cwd()} (edits auto-save to intent.yaml; MCP pushes from Claude Code / Codex / Cursor sync automatically).`
        );
        console.log("Press Ctrl+C to stop.");
        if (!flags["no-open"]) {
          const openCmd =
            process.platform === "darwin"
              ? "open"
              : process.platform === "win32"
                ? "cmd"
                : "xdg-open";
          const openArgs =
            process.platform === "win32"
              ? ["/c", "start", "", handle.url]
              : [handle.url];
          try {
            const child = spawn(openCmd, openArgs, {
              detached: true,
              stdio: "ignore",
            });
            child.on("error", () => {
              // Headless environment (e.g. missing xdg-open) — URL already printed above
            });
            child.unref();
          } catch {
            // Headless environment — URL already printed above
          }
        }
        await new Promise<void>((resolveWait) => {
          const shutdown = () => {
            void handle.close().finally(() => resolveWait());
          };
          process.once("SIGINT", shutdown);
          process.once("SIGTERM", shutdown);
        });
        break;
      }

      case "setup": {
        const { flags, positional } = parseFlags(rest);
        const ecosystem = positional[0];
        if (!ecosystem) {
          throw new Error(
            "Specify an ecosystem: antigravity, claude, claude-desktop, codex, cursor, or grok."
          );
        }
        runSetup(
          ecosystem,
          flags.install,
          flags.force === true,
          flags.published === true
        );
        break;
      }

      default:
        throw new Error(`Unknown command "${command}". Run 'railspec --help'.`);
    }
  } catch (err) {
    process.stderr.write(
      `[railspec] Error: ${err instanceof Error ? err.message : String(err)}\n`
    );
    process.exit(1);
  }
}

main();
