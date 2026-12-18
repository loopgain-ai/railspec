import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import {
  type AmbiguityIssue,
  AmbiguityIssueSchema,
  BindingTypeSchema,
  type FinalAuditResult,
  FinalAuditResultSchema,
  type IntentGraph,
  IntentGraphSchema,
  InvariantSchema,
  type RecentWorkspaceEntry,
  type SuggestedInvariant,
  SuggestedInvariantSchema,
  type WorkspaceSpecEntry,
} from "../src/ir/schema";
import {
  type ControlDecision,
  ControlDecisionSchema,
  type EpisodeStatusSnapshot,
  type VerificationPacket,
  VerificationPacketSchema,
} from "../src/ir/contract";
import {
  type CounterexampleCase,
  CounterexampleCaseSchema,
} from "../src/engine/counterexamples";
import { parseIntentYaml } from "../src/ir/yaml";
import {
  compileToAgentMarkdown,
  compileToPytest,
  compileToVitest,
  compileToYaml,
} from "../src/engine/compiler";
import {
  defaultDriftReportRelativePath,
  detectGraphDrift,
  formatDriftReportMarkdown,
  reconcileStructuralDrift,
} from "../src/engine/drift";
import {
  type GuardrailDecision,
  GuardrailEngine,
} from "../src/runtime/guardrail";
import { redactInlineSecrets } from "../src/runtime/redact";

const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const PROTOCOL_VERSION = "2024-11-05";
const MCP_UI_EXTENSION_ID = "io.modelcontextprotocol/ui";
const STUDIO_APP_URI = "ui://railspec/studio.html";
const LEGACY_STUDIO_APP_URI = "ui://intent-studio/app.html";
const STUDIO_APP_MIME = "text/html;profile=mcp-app";
const APP_VISIBLE_TOOL_META = {
  ui: { visibility: ["model", "app"] as const },
};
const LOCAL_READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const LOCAL_WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const UPSTREAM_REQUEST_TIMEOUT_MS = 30_000;
const SERVER_INFO = {
  name: "railspec-mcp",
  version: "0.1.4",
};

const STUDIO_APP_UI_META = {
  prefersBorder: false,
  csp: {
    connectDomains: [] as string[],
    resourceDomains: [] as string[],
  },
};

const SPEC_EXTENSIONS = [".yaml", ".yml"] as const;
const REPORT_EXTENSIONS = [".md"] as const;
const READ_CONTEXT_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".rb",
  ".java",
  ".kt",
  ".cs",
  ".php",
  ".sql",
  ".prisma",
  ".json",
  ".graphql",
  ".gql",
  ".yaml",
  ".yml",
] as const;

const MUTATING_TOOLS = new Set([
  "intent_write",
  "intent_apply_binding",
  "intent_lock_assertion",
  "intent_add_invariant",
  "intent_compile",
  "guardrail_reload_spec",
]);

const SENSITIVE_KEY_PATTERN =
  /(pass(word|wd)?|secret|token|api[-_]?key|auth(orization)?|cookie|private[-_]?key|credential|ssn|credit[-_]?card)/i;

const SENSITIVE_ENV_PATTERN =
  /(^|_)(API_?KEY|ACCESS_?KEY|SIGNING_?KEY|ENCRYPTION_?KEY|MASTER_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_?KEY|AUTH|COOKIE|CREDENTIALS?|DATABASE_URL|REDIS_URL|CONNECTION_STRING|DSN)(_|$)/i;

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface AuditEntry {
  timestamp: string;
  source: "direct" | "upstream_proxy";
  tool: string;
  payload: Record<string, unknown>;
  decision: GuardrailDecision;
}

interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

interface McpToolDefinition {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
  _meta?: Record<string, unknown>;
}

const BUILTIN_TOOLS: McpToolDefinition[] = [
  {
    name: "intent_open_studio",
    title: "RailSpec Studio",
    description:
      "Open the interactive RailSpec Studio (Typed NL bindings, edge-case assertions, runtime guardrails, Spatial Canvas, and Drift verification) bound to the active intent.yaml.",
    inputSchema: {
      type: "object",
      properties: {
        specPath: {
          type: "string",
          description: "Optional path to an intent.yaml file to load.",
        },
        phase: {
          type: "string",
          enum: ["p1", "p2", "p3", "p4", "p5"],
          description:
            "Optional phase tab to focus initially (p1=Typed NL, p2=Edge Cases, p3=Guardrails, p4=Spatial Canvas, p5=Drift).",
        },
        issues: {
          type: "array",
          description:
            "Optional Phase 1 ambiguity lint highlights to display immediately inside Studio's Typed NL editor.",
          items: {
            type: "object",
            properties: {
              phrase: { type: "string" },
              reason: { type: "string" },
              suggestions: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string" },
                    type: {
                      type: "string",
                      enum: ["query_filter", "threshold", "action", "entity", "custom"],
                    },
                    schema_ref: { type: "string" },
                    definition: { type: "string" },
                    recommended: {
                      type: "boolean",
                      description:
                        "Set true on the single AI-recommended option for this phrase; shown at the top with (Recommended) in the headline.",
                    },
                    rationale: {
                      type: "string",
                      description:
                        "Optional brief reason why this option is recommended.",
                    },
                  },
                  required: ["label", "type", "definition"],
                },
              },
            },
            required: ["phrase", "reason", "suggestions"],
          },
        },
        counterexamples: {
          type: "array",
          description:
            "Optional Phase 2 edge-case counterexample cards to display immediately inside Studio's Edge Cases panel.",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              scenario: { type: "string" },
              question: { type: "string" },
              binding_id: { type: "string" },
              input: { type: "object", additionalProperties: true },
              options: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string" },
                    expected: { type: "object", additionalProperties: true },
                    recommended: { type: "boolean" },
                    rationale: { type: "string" },
                  },
                  required: ["label", "expected"],
                },
              },
            },
            required: ["id", "scenario", "question", "input", "options"],
          },
        },
        suggestedInvariants: {
          type: "array",
          description:
            "Optional Phase 3 tailored guardrail suggestions to display immediately inside Studio's Guardrails panel.",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              rule: { type: "string" },
              on_violation: {
                type: "string",
                enum: ["halt_and_alert", "block_call", "require_approval"],
              },
              required: { type: "boolean" },
              tools: {
                type: "array",
                items: { type: "string" },
                description:
                  "Optional list of tool names this invariant applies to (e.g. ['write_file', 'edit_file']).",
              },
              rationale: { type: "string" },
              recommended: { type: "boolean" },
              test_tool: { type: "string" },
              test_payload: { type: "object", additionalProperties: true },
            },
            required: ["label", "rule", "on_violation"],
          },
        },
        finalAudit: {
          type: "object",
          description:
            "Optional Phase 5 Final Verification & Tier 2 Audit result to display directly in Studio's Drift & Verify panel.",
          properties: {
            status: { type: "string", enum: ["pass", "warn", "fail"] },
            timestamp: { type: "string" },
            summary: { type: "string" },
            testsPassed: { type: "number" },
            testsFailed: { type: "number" },
            reportPath: { type: "string" },
            gates: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  status: { type: "string", enum: ["pass", "warn", "fail"] },
                  summary: { type: "string" },
                },
                required: ["name", "status", "summary"],
              },
            },
          },
          required: ["status", "timestamp", "summary", "gates"],
        },
      },
    },
    annotations: LOCAL_READ_ANNOTATIONS,
    _meta: {
      ui: {
        resourceUri: STUDIO_APP_URI,
        visibility: ["model", "app"],
      },
      "ui/resourceUri": STUDIO_APP_URI,
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "RailSpec Studio" },
          { type: "global", title: "RailSpec Studio" },
        ],
      },
    },
  },
  {
    name: "intent_list_specs",
    title: "List Workspace Specs",
    description:
      "List the repo-level intent.yaml and all per-feature specs/*.intent.yaml files in the target workspace (pass workspaceRoot to avoid ambiguity in multi-workspace hosts).",
    inputSchema: {
      type: "object",
      properties: {
        workspaceRoot: {
          type: "string",
          description:
            "Optional absolute path to the workspace directory to inspect (recommended in multi-workspace hosts).",
        },
        specPath: {
          type: "string",
          description:
            "Optional spec file path whose workspace should be inspected.",
        },
      },
    },
    annotations: LOCAL_READ_ANNOTATIONS,
    _meta: APP_VISIBLE_TOOL_META,
  },
  {
    name: "intent_read",
    title: "Read IntentGraph",
    description:
      "Read a RailSpec IntentGraph IR (intent, bindings, assertions, invariants, layout) and its YAML serialization. Pass specPath to target a specific workspace spec.",
    inputSchema: {
      type: "object",
      properties: {
        specPath: {
          type: "string",
          description: "Optional path to load before reading.",
        },
        activate: {
          type: "boolean",
          description:
            "If true and specPath is provided, make that spec the active server spec (used by explicit UI switches; omitted for background polls).",
        },
      },
    },
    annotations: LOCAL_READ_ANNOTATIONS,
    _meta: APP_VISIBLE_TOOL_META,
  },
  {
    name: "intent_write",
    title: "Write IntentGraph",
    description:
      "Validate an IntentGraph against IntentGraphSchema, persist it to intent.yaml on disk, and refresh the active GuardrailEngine.",
    inputSchema: {
      type: "object",
      properties: {
        graph: {
          type: "object",
          description: "Full IntentGraph object matching IR v0.1 schema.",
          additionalProperties: true,
        },
        specPath: {
          type: "string",
          description:
            "Optional file path to write to (defaults to the active spec path or ./intent.yaml).",
        },
      },
      required: ["graph"],
    },
    annotations: LOCAL_WRITE_ANNOTATIONS,
    _meta: APP_VISIBLE_TOOL_META,
  },
  {
    name: "intent_apply_binding",
    title: "Bind Ambiguous Phrase (Phase 1)",
    description:
      "Lock an ambiguous phrase in intent.raw to a concrete typed definition in bindings[] and persist intent.yaml.",
    inputSchema: {
      type: "object",
      properties: {
        specPath: {
          type: "string",
          description: "Optional path to the target intent.yaml file.",
        },
        phrase: {
          type: "string",
          description: "Exact substring from intent.raw to bind.",
        },
        type: {
          type: "string",
          enum: ["query_filter", "threshold", "action", "entity", "custom"],
        },
        definition: {
          type: "string",
          description: "Concrete, unambiguous rule or expression.",
        },
        schema_ref: {
          type: "string",
          description: "Optional file#symbol, table.column, type, or tool identifier.",
        },
      },
      required: ["phrase", "type", "definition"],
    },
    annotations: LOCAL_WRITE_ANNOTATIONS,
  },
  {
    name: "intent_lock_assertion",
    title: "Lock Edge-Case Assertion (Phase 2)",
    description:
      "Add or update a verified input -> expected edge-case assertion in assertions[] and persist intent.yaml.",
    inputSchema: {
      type: "object",
      properties: {
        specPath: {
          type: "string",
          description: "Optional path to the target intent.yaml file.",
        },
        id: {
          type: "string",
          description: "Assertion ID (e.g. edge-01). Auto-generated if omitted.",
        },
        scenario: {
          type: "string",
          description: "Short human description of the edge case.",
        },
        binding_id: {
          type: "string",
          description: "Optional binding ID (e.g. bind-1) that this assertion tests.",
        },
        input: {
          type: "object",
          additionalProperties: true,
        },
        expected: {
          type: "object",
          additionalProperties: true,
        },
      },
      required: ["scenario", "input", "expected"],
    },
    annotations: LOCAL_WRITE_ANNOTATIONS,
  },
  {
    name: "intent_add_invariant",
    title: "Add Runtime Invariant (Phase 3)",
    description:
      "Add or update a deterministic runtime guardrail rule in invariants[], reload GuardrailEngine, and persist intent.yaml.",
    inputSchema: {
      type: "object",
      properties: {
        specPath: {
          type: "string",
          description: "Optional path to the target intent.yaml file.",
        },
        id: {
          type: "string",
          description: "Invariant ID (e.g. inv-01). Auto-generated if omitted.",
        },
        when: {
          type: "string",
          description:
            "Optional conditional guard expression (e.g. \"env == 'prod'\"). Rule only fires when this condition matches.",
        },
        rule: {
          type: "string",
          description:
            "Deterministic rule expression (e.g. 'batch_size <= 500', \"tool != 'db.drop_table'\", \"command !invokes 'git push --force'\", \"path !endsWith '.env'\").",
        },
        on_violation: {
          type: "string",
          enum: ["halt_and_alert", "block_call", "require_approval"],
        },
        required: {
          type: "boolean",
          description:
            "If true, fail closed when the rule's field is missing from the tool call payload.",
        },
        tools: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional list of tool names or canonical groups this invariant applies to (e.g. ['file_write'], ['shell']).",
        },
      },
      required: ["rule", "on_violation"],
    },
    annotations: LOCAL_WRITE_ANNOTATIONS,
  },
  {
    name: "intent_compile",
    title: "Compile RailSpec",
    description:
      "Compile an IntentGraph into intent.yaml, an Agent Spec (.md), Vitest tests (.test.ts), or pytest tests (.py), optionally writing the file to disk.",
    inputSchema: {
      type: "object",
      properties: {
        specPath: {
          type: "string",
          description: "Optional path to the target intent.yaml file.",
        },
        format: {
          type: "string",
          enum: ["yaml", "markdown", "vitest", "pytest"],
          description: "Target output format (default: markdown).",
        },
        outPath: {
          type: "string",
          description: "Optional file path to write the compiled output to.",
        },
      },
    },
    annotations: LOCAL_WRITE_ANNOTATIONS,
  },
  {
    name: "intent_check_drift",
    title: "Check Contract Drift",
    description:
      "Run deterministic Tier 1 drift verification on an intent.yaml (binding offsets, on-disk file#symbol schema references, invariant syntax, orphaned canvas nodes, and optional multi-language test coverage), optionally auto-fixing structural drift, and returning a Tier 2 semantic review checklist for the host agent.",
    inputSchema: {
      type: "object",
      properties: {
        specPath: {
          type: "string",
          description: "Optional path to the target intent.yaml file.",
        },
        testPath: {
          type: "string",
          description:
            "Optional path to a test file (.ts, .py, _test.go, etc.) to verify every assertion ID is present.",
        },
        schemaPath: {
          type: "string",
          description:
            "Optional path to a workspace schema file (SQL/TS/Prisma/Python) to cross-check binding schema_ref fields.",
        },
        fix: {
          type: "boolean",
          description:
            "If true, deterministically auto-fix stale binding offsets and prune orphaned layout.nodes[] and persist intent.yaml.",
        },
        writeReport: {
          type: "boolean",
          description:
            "If true, write a Markdown drift report to .railspec/reports/<date>_<id>_drift_report.md (auto-gitignored via .railspec/.gitignore).",
        },
        reportPath: {
          type: "string",
          description:
            "Optional custom file path for writing the Markdown drift report (defaults to .railspec/reports/ when writeReport is true).",
        },
      },
    },
    annotations: LOCAL_WRITE_ANNOTATIONS,
  },
  {
    name: "guardrail_evaluate_tool_call",
    title: "Evaluate Tool Call Guardrails",
    description:
      "Deterministically evaluate a proposed agent tool call against all invariants[] in the target or active intent.yaml before execution.",
    inputSchema: {
      type: "object",
      properties: {
        specPath: {
          type: "string",
          description: "Optional path to a specific intent.yaml to evaluate against.",
        },
        tool: {
          type: "string",
          description: "Tool name to evaluate (e.g. email.send_template)",
        },
        payload: {
          type: "object",
          description: "Key-value arguments passed to the tool call",
          additionalProperties: true,
        },
      },
      required: ["tool"],
    },
    annotations: LOCAL_READ_ANNOTATIONS,
  },
  {
    name: "guardrail_list_invariants",
    title: "List Active Invariants",
    description:
      "Inspect the target or currently loaded IntentGraph spec metadata and all enforced runtime invariants[].",
    inputSchema: {
      type: "object",
      properties: {
        specPath: {
          type: "string",
          description: "Optional path to a specific intent.yaml to inspect.",
        },
      },
    },
    annotations: LOCAL_READ_ANNOTATIONS,
  },
  {
    name: "guardrail_reload_spec",
    title: "Reload intent.yaml Spec",
    description:
      "Reload the active intent.yaml from disk (or switch to a different intent.yaml path) and validate it against IntentGraphSchema.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "Optional file path to an intent.yaml file. Omit to reload the current file.",
        },
      },
    },
    annotations: LOCAL_WRITE_ANNOTATIONS,
  },
  {
    name: "guardrail_get_audit_log",
    title: "Get Guardrail Audit Log",
    description:
      "Return recent tool-call guardrail evaluations and enforcement decisions (sensitive payload fields redacted).",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "number",
          description: "Maximum number of recent entries to return (default 20).",
        },
      },
    },
    annotations: LOCAL_READ_ANNOTATIONS,
  },
];

const BUILTIN_TOOL_NAMES = new Set(BUILTIN_TOOLS.map((t) => t.name));

function createUninitializedWorkspaceGraph(workspaceRoot: string): IntentGraph {
  const rawName = basename(workspaceRoot) || "workspace";
  const safeId =
    rawName
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[^a-z0-9]+|-+$/g, "")
      .slice(0, 56) || "workspace";
  return {
    version: "0.1",
    id: `${safeId}-core`,
    intent: {
      raw: `Describe the core contract and safety rules for ${rawName}.`,
    },
    bindings: [],
    assertions: [],
    invariants: [],
  };
}

function isFilesystemRoot(dirPath: string): boolean {
  const normalized = resolve(dirPath);
  return dirname(normalized) === normalized;
}

function formatUninitializedWorkspaceMessage(workspaceDir: string): string {
  if (isFilesystemRoot(workspaceDir)) {
    return (
      `RailSpec MCP was started without a project directory (cwd is "${workspaceDir}", common in GUI hosts like Claude Desktop). ` +
      `Pass an explicit \`specPath: "/path/to/your/project/intent.yaml"\` (or add \`"--root", "/path/to/your/project"\` in your MCP config, or run \`npx railspec init\` inside a project folder).`
    );
  }
  return `No intent.yaml is initialized in workspace "${workspaceDir}". Pass specPath or create one with intent_write / \`npx railspec init\`.`;
}

function findSpecInRoot(dir: string): string | null {
  const yamlPath = join(dir, "intent.yaml");
  if (existsSync(yamlPath)) return canonicalizePath(yamlPath);
  const ymlPath = join(dir, "intent.yml");
  if (existsSync(ymlPath)) return canonicalizePath(ymlPath);
  return null;
}

function createDefaultGraph(): IntentGraph {
  return {
    version: "0.1",
    id: "trial-expiry-notifier",
    intent: {
      raw: "Notify active users when their trial is almost over.",
      schema_context: `CREATE TABLE users (\n  id UUID PRIMARY KEY,\n  status TEXT,\n  last_login_at TIMESTAMP,\n  trial_ends_at TIMESTAMP\n);`,
    },
    bindings: [],
    assertions: [],
    invariants: [],
  };
}

function canonicalizePath(targetPath: string, depth = 0): string {
  if (depth > 20) {
    throw new Error(`Too many symbolic link levels while resolving "${targetPath}"`);
  }
  const abs = resolve(targetPath);
  if (existsSync(abs)) {
    return realpathSync(abs);
  }
  const missingSegments: string[] = [];
  let cursor = abs;
  while (true) {
    try {
      const st = lstatSync(cursor);
      if (st.isSymbolicLink()) {
        const linkTarget = readlinkSync(cursor);
        const resolvedLink = resolve(dirname(cursor), linkTarget);
        const combined =
          missingSegments.length > 0
            ? join(resolvedLink, ...missingSegments)
            : resolvedLink;
        return canonicalizePath(combined, depth + 1);
      }
      break;
    } catch {
      const parent = dirname(cursor);
      if (parent === cursor) break;
      missingSegments.unshift(relative(parent, cursor));
      cursor = parent;
    }
  }
  const realBase = existsSync(cursor) ? realpathSync(cursor) : cursor;
  return join(realBase, ...missingSegments);
}

function isWithinRoot(canonicalTarget: string, canonicalRoot: string): boolean {
  const prefix = canonicalRoot.endsWith(sep)
    ? canonicalRoot
    : `${canonicalRoot}${sep}`;
  return canonicalTarget === canonicalRoot || canonicalTarget.startsWith(prefix);
}

function resolveConfinedPath(
  rootDir: string,
  inputPath: string,
  allowedExts: readonly string[]
): string {
  const trimmed = inputPath.trim();
  if (!trimmed || trimmed.includes("\0")) {
    throw new Error("Invalid file path");
  }
  const candidate = resolve(rootDir, trimmed);
  const canonical = canonicalizePath(candidate);
  if (!isWithinRoot(canonical, rootDir)) {
    throw new Error(`Path "${inputPath}" escapes workspace root "${rootDir}"`);
  }
  const lower = canonical.toLowerCase();
  if (!allowedExts.some((ext) => lower.endsWith(ext))) {
    throw new Error(
      `Path "${inputPath}" must end with one of: ${allowedExts.join(", ")}`
    );
  }
  return canonical;
}

function redactAuditValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[Truncated]";
  if (typeof value === "string") return redactInlineSecrets(value);
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactAuditValue(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = "[REDACTED]";
    } else {
      out[key] = redactAuditValue(val, depth + 1);
    }
  }
  return out;
}

function buildSanitizedUpstreamEnv(): NodeJS.ProcessEnv {
  const allowlist = new Set(
    (process.env.RAILSPEC_UPSTREAM_ENV_ALLOWLIST ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const env: NodeJS.ProcessEnv = {};
  for (const [key, val] of Object.entries(process.env)) {
    if (val === undefined) continue;
    if (allowlist.has(key) || !SENSITIVE_ENV_PATTERN.test(key)) {
      env[key] = val;
    }
  }
  return env;
}

export function loadIntentSpecFile(specPath: string): {
  graph: IntentGraph;
  rawYaml: string;
  resolvedPath: string;
} {
  const resolvedPath = resolve(specPath);
  const rawYaml = readFileSync(resolvedPath, "utf8");
  const graph = parseIntentYaml(rawYaml);
  return { graph, rawYaml, resolvedPath };
}

function resolveStudioAppHtmlPath(): string | null {
  const envPath =
    process.env.RAILSPEC_STUDIO_APP_HTML ?? process.env.INTENT_STUDIO_APP_HTML;
  if (envPath) {
    const resolvedEnv = resolve(envPath);
    if (
      resolvedEnv.toLowerCase().endsWith(".html") &&
      existsSync(resolvedEnv)
    ) {
      return resolvedEnv;
    }
  }
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(currentDir, "studio-app.html"),
    join(currentDir, "..", "dist-mcp", "studio-app.html"),
    resolve("dist-mcp/studio-app.html"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

class UpstreamMcpClient {
  private child: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private closed = false;
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (reason: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  private rejectAllPending(err: Error): void {
    this.closed = true;
    for (const [, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    this.pending.clear();
  }

  constructor(
    command: string,
    args: string[],
    private readonly timeoutMs = UPSTREAM_REQUEST_TIMEOUT_MS
  ) {
    this.child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: buildSanitizedUpstreamEnv(),
    });

    this.child.on("error", (err) => {
      this.rejectAllPending(
        new Error(`Upstream MCP process error: ${err.message}`)
      );
    });
    this.child.stdin.on("error", (err) => {
      this.rejectAllPending(
        new Error(`Upstream MCP stdin error: ${err.message}`)
      );
    });

    const rl = createInterface({ input: this.child.stdout });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as JsonRpcResponse;
        if (typeof msg.id === "number" && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id)!;
          clearTimeout(entry.timer);
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(
              new Error(
                `Upstream error (${msg.error.code}): ${msg.error.message}`
              )
            );
          } else {
            entry.resolve(msg.result);
          }
        }
      } catch (err) {
        process.stderr.write(
          `[railspec-mcp] Failed to parse upstream stdout: ${String(err)}\n`
        );
      }
    });

    this.child.stderr.on("data", (chunk: Buffer) => {
      process.stderr.write(`[upstream] ${chunk.toString("utf8")}`);
    });

    this.child.on("exit", (code) => {
      this.rejectAllPending(new Error(`Upstream MCP server exited (code ${code})`));
    });
  }

  request(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new Error("Upstream MCP server is closed"));
    }
    const id = this.nextId++;
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rejectReq(
            new Error(
              `Upstream MCP request "${method}" timed out after ${this.timeoutMs}ms`
            )
          );
        }
      }, this.timeoutMs);
      this.pending.set(id, { resolve: resolveReq, reject: rejectReq, timer });
      const payload: JsonRpcRequest = {
        jsonrpc: "2.0",
        id,
        method,
        ...(params ? { params } : {}),
      };
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    if (this.closed) return;
    const payload: JsonRpcRequest = {
      jsonrpc: "2.0",
      method,
      ...(params ? { params } : {}),
    };
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  async initialize(): Promise<void> {
    await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: SERVER_INFO,
    });
    this.notify("notifications/initialized");
  }

  close(): void {
    for (const [, waiter] of this.pending) {
      clearTimeout(waiter.timer);
    }
    this.pending.clear();
    this.child.kill();
  }
}

interface SpecStudioState {
  pushedIssues: AmbiguityIssue[];
  pushedCounterexamples: CounterexampleCase[];
  pushedInvariants: SuggestedInvariant[];
  pushedFinalAudit: FinalAuditResult | null;
  stateVersion: number;
}

function ensureRailspecGitignore(railspecDir: string): void {
  try {
    mkdirSync(railspecDir, { recursive: true });
    const gitignorePath = join(railspecDir, ".gitignore");
    if (!existsSync(gitignorePath)) {
      writeFileSync(
        gitignorePath,
        "# Auto-generated by RailSpec — keep local drift reports and Studio cache untracked\n*\n",
        "utf8"
      );
    }
  } catch {
    // Best-effort local ignore file
  }
}

export class GuardrailMcpServer {
  private specPath: string | null = null;
  private graph: IntentGraph = createDefaultGraph();
  private rawYaml = "";
  private engine = new GuardrailEngine([]);
  private auditLog: AuditEntry[] = [];
  private studioStateBySpec = new Map<string, SpecStudioState>();
  private upstream: UpstreamMcpClient | null = null;
  private upstreamInitialized = false;
  private rootDir: string;
  private readonly dataDir: string | null;
  private readonly rootDirLocked: boolean;
  private readonly readonlyMode: boolean;
  private readonly requestClient?: (
    method: string,
    params?: Record<string, unknown>
  ) => Promise<unknown>;
  private clientSupportsRoots = false;
  private clientSupportsUiExtension = false;
  private cachedHostRoots: string[] | null = null;

  constructor(options: {
    specPath?: string;
    rootDir?: string;
    dataDir?: string;
    readonly?: boolean;
    upstreamCommand?: string;
    upstreamArgs?: string[];
    requestClient?: (
      method: string,
      params?: Record<string, unknown>
    ) => Promise<unknown>;
  }) {
    const cwdCanonical = canonicalizePath(process.cwd());
    // Default to read-only enforcement mode whenever wrapping an upstream MCP server
    this.readonlyMode = options.readonly ?? Boolean(options.upstreamCommand);
    this.rootDirLocked = Boolean(options.rootDir) || this.readonlyMode;
    this.dataDir =
      options.dataDir && options.dataDir.trim()
        ? resolve(options.dataDir.trim())
        : null;
    this.requestClient = options.requestClient;

    if (options.rootDir) {
      this.rootDir = canonicalizePath(options.rootDir);
    } else if (options.specPath) {
      const specDirCanonical = canonicalizePath(dirname(resolve(options.specPath)));
      this.rootDir = isWithinRoot(specDirCanonical, cwdCanonical)
        ? cwdCanonical
        : specDirCanonical;
    } else {
      this.rootDir = cwdCanonical;
    }

    if (options.specPath) {
      this.loadSpec(options.specPath);
    } else {
      const isPluginDir =
        existsSync(join(this.rootDir, "plugin.json")) &&
        existsSync(join(this.rootDir, "mcp_config.json"));
      const defaultCandidate = resolve(this.rootDir, "intent.yaml");
      if (!isPluginDir && existsSync(defaultCandidate)) {
        this.loadSpec(defaultCandidate);
      } else {
        this.rawYaml = "";
      }
    }
    if (options.upstreamCommand) {
      if (!this.specPath) {
        throw new Error(
          "Upstream MCP proxy mode requires an intent.yaml spec (pass --spec <path> or run from a directory with intent.yaml)."
        );
      }
      this.upstream = new UpstreamMcpClient(
        options.upstreamCommand,
        options.upstreamArgs ?? []
      );
    }
  }

  private confinePath(inputPath: string, allowedExts: readonly string[]): string {
    return resolveConfinedPath(this.rootDir, inputPath, allowedExts);
  }

  private specStateKey(specPath: string | null): string {
    return specPath ? canonicalizePath(specPath) : "__default__";
  }

  private studioStateDiskLocation(canonicalSpecPath: string): {
    filePath: string;
    entryKey: string;
  } {
    const workspaceRoot = this.inferWorkspaceRoot(canonicalSpecPath);
    const filePath = join(workspaceRoot, ".railspec", "studio-state.json");
    const rel = relative(workspaceRoot, canonicalSpecPath) || basename(canonicalSpecPath);
    const entryKey = rel.split(sep).join("/");
    return { filePath, entryKey };
  }

  private loadPersistedStudioState(canonicalSpecPath: string): SpecStudioState | null {
    try {
      const { filePath, entryKey } = this.studioStateDiskLocation(canonicalSpecPath);
      if (!existsSync(filePath)) return null;
      const raw = JSON.parse(readFileSync(filePath, "utf8")) as {
        specs?: Record<string, unknown>;
      };
      const entry = raw?.specs?.[entryKey] as
        | {
            pushedIssues?: unknown[];
            pushedCounterexamples?: unknown[];
            pushedInvariants?: unknown[];
            pushedFinalAudit?: unknown;
            stateVersion?: unknown;
          }
        | undefined;
      if (!entry || typeof entry !== "object") return null;

      const pushedIssues: AmbiguityIssue[] = [];
      if (Array.isArray(entry.pushedIssues)) {
        for (const item of entry.pushedIssues) {
          const parsed = AmbiguityIssueSchema.safeParse(item);
          if (!parsed.success) continue;
          const start =
            typeof (item as { start?: unknown }).start === "number"
              ? (item as { start: number }).start
              : 0;
          const end =
            typeof (item as { end?: unknown }).end === "number"
              ? (item as { end: number }).end
              : start + parsed.data.phrase.length;
          pushedIssues.push({ ...parsed.data, start, end });
        }
      }

      const pushedCounterexamples: CounterexampleCase[] = [];
      if (Array.isArray(entry.pushedCounterexamples)) {
        for (const item of entry.pushedCounterexamples) {
          const parsed = CounterexampleCaseSchema.safeParse(item);
          if (parsed.success) pushedCounterexamples.push(parsed.data);
        }
      }

      const pushedInvariants: SuggestedInvariant[] = [];
      if (Array.isArray(entry.pushedInvariants)) {
        for (const item of entry.pushedInvariants) {
          const parsed = SuggestedInvariantSchema.safeParse(item);
          if (parsed.success) pushedInvariants.push(parsed.data);
        }
      }

      let pushedFinalAudit: FinalAuditResult | null = null;
      if (entry.pushedFinalAudit && typeof entry.pushedFinalAudit === "object") {
        const parsed = FinalAuditResultSchema.safeParse(entry.pushedFinalAudit);
        if (parsed.success) pushedFinalAudit = parsed.data;
      }

      const stateVersion =
        typeof entry.stateVersion === "number" && Number.isFinite(entry.stateVersion)
          ? Math.max(1, Math.floor(entry.stateVersion))
          : 1;

      return {
        pushedIssues,
        pushedCounterexamples,
        pushedInvariants,
        pushedFinalAudit,
        stateVersion,
      };
    } catch {
      return null;
    }
  }

  private persistStudioState(specPath: string | null, state: SpecStudioState): void {
    if (this.readonlyMode || !specPath) return;
    try {
      const canonical = canonicalizePath(specPath);
      const { filePath, entryKey } = this.studioStateDiskLocation(canonical);
      let doc: { version: 1; specs: Record<string, SpecStudioState> } = {
        version: 1,
        specs: {},
      };
      if (existsSync(filePath)) {
        try {
          const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
            specs?: Record<string, SpecStudioState>;
          };
          if (parsed?.specs && typeof parsed.specs === "object") {
            doc.specs = { ...parsed.specs };
          }
        } catch {
          // Overwrite corrupt local cache cleanly
        }
      }
      doc.specs[entryKey] = state;
      ensureRailspecGitignore(dirname(filePath));
      writeFileSync(filePath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
    } catch {
      // Best-effort local cache persistence; never fail tool calls on read-only FS
    }
  }

  private getStudioState(specPath: string | null): SpecStudioState {
    const key = this.specStateKey(specPath);
    let state = this.studioStateBySpec.get(key);
    if (!state) {
      state =
        (specPath ? this.loadPersistedStudioState(key) : null) ?? {
          pushedIssues: [],
          pushedCounterexamples: [],
          pushedInvariants: [],
          pushedFinalAudit: null,
          stateVersion: 1,
        };
      this.studioStateBySpec.set(key, state);
    }
    return state;
  }

  private inferWorkspaceRoot(canonicalSpecPath: string): string {
    if (this.rootDirLocked) return this.rootDir;
    let cursor = dirname(canonicalSpecPath);
    for (let depth = 0; depth < 4; depth++) {
      if (basename(cursor) === "specs") {
        const parent = dirname(cursor);
        if (
          existsSync(join(parent, "intent.yaml")) ||
          existsSync(join(parent, "intent.yml")) ||
          existsSync(join(parent, "package.json")) ||
          existsSync(join(parent, ".git"))
        ) {
          return parent;
        }
      }
      const next = dirname(cursor);
      if (next === cursor) break;
      cursor = next;
    }
    return dirname(canonicalSpecPath);
  }

  private resolveSpecPath(inputPath: string, updateRootDir = true): string {
    const trimmed = inputPath.trim();
    if (!trimmed || trimmed.includes("\0")) {
      throw new Error("Invalid file path");
    }
    if (this.rootDirLocked || !isAbsolute(trimmed)) {
      return this.confinePath(trimmed, SPEC_EXTENSIONS);
    }
    const canonical = canonicalizePath(trimmed);
    const lower = canonical.toLowerCase();
    if (!SPEC_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
      throw new Error(
        `Path "${inputPath}" must end with one of: ${SPEC_EXTENSIONS.join(", ")}`
      );
    }
    if (updateRootDir && !isWithinRoot(canonical, this.rootDir)) {
      this.rootDir = this.inferWorkspaceRoot(canonical);
    }
    return canonical;
  }

  private readActiveWorkspaceFromDataDir(): {
    workspaceRoot: string;
    specPath: string | null;
  } | null {
    if (!this.dataDir || this.rootDirLocked) return null;
    try {
      const filePath = join(this.dataDir, "active-workspace.json");
      if (!existsSync(filePath)) return null;
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
        workspaceRoot?: unknown;
      };
      if (
        typeof parsed?.workspaceRoot !== "string" ||
        !parsed.workspaceRoot.trim() ||
        !existsSync(parsed.workspaceRoot)
      ) {
        return null;
      }
      const workspaceRoot = canonicalizePath(parsed.workspaceRoot);
      const specPath = findSpecInRoot(workspaceRoot);
      return { workspaceRoot, specPath };
    } catch {
      return null;
    }
  }

  private async resolveHostActiveWorkspace(): Promise<{
    workspaceRoot: string;
    specPath: string | null;
  } | null> {
    if (this.rootDirLocked) return null;
    const fromHook = this.readActiveWorkspaceFromDataDir();
    if (fromHook) return fromHook;

    if (this.clientSupportsRoots && this.requestClient) {
      try {
        if (!this.cachedHostRoots) {
          const res = (await this.requestClient("roots/list")) as {
            roots?: Array<{ uri?: string }>;
          };
          const dirs: string[] = [];
          for (const r of res?.roots ?? []) {
            if (typeof r?.uri === "string" && r.uri.startsWith("file://")) {
              try {
                const localPath = fileURLToPath(r.uri);
                if (existsSync(localPath)) {
                  dirs.push(canonicalizePath(localPath));
                }
              } catch {
                // Skip invalid file URI
              }
            }
          }
          this.cachedHostRoots = dirs;
        }
        const primary = this.cachedHostRoots[0];
        if (primary) {
          return {
            workspaceRoot: primary,
            specPath: findSpecInRoot(primary),
          };
        }
      } catch {
        // Host did not respond to roots/list
      }
    }
    return null;
  }

  private uninitializedStudioPayload(workspaceRoot: string, phase?: string) {
    const emptyGraph = createUninitializedWorkspaceGraph(workspaceRoot);
    return {
      initialized: false,
      workspaceRoot,
      specPath: null,
      phase: phase ?? "p1",
      graph: emptyGraph,
      yaml: compileToYaml(emptyGraph),
      issues: [] as AmbiguityIssue[],
      counterexamples: [] as CounterexampleCase[],
      suggestedInvariants: [] as SuggestedInvariant[],
      finalAudit: null as FinalAuditResult | null,
      availableSpecs: this.listWorkspaceSpecs(workspaceRoot, null),
      recentWorkspaces: this.listRecentWorkspaces(workspaceRoot, null),
      stateVersion: 1,
    };
  }

  private loadRecentSpecPaths(): string[] {
    if (!this.dataDir || this.rootDirLocked) return [];
    try {
      const filePath = join(this.dataDir, "recent-specs.json");
      if (!existsSync(filePath)) return [];
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
        specs?: unknown;
      };
      if (!Array.isArray(parsed?.specs)) return [];
      const out: string[] = [];
      for (const item of parsed.specs) {
        if (typeof item === "string" && item.trim() && existsSync(item)) {
          out.push(canonicalizePath(item));
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  private recordRecentSpecPath(canonicalSpecPath: string): void {
    if (!this.dataDir || this.rootDirLocked || this.readonlyMode) return;
    try {
      const existing = this.loadRecentSpecPaths().filter(
        (p) => p !== canonicalSpecPath
      );
      const next = [canonicalSpecPath, ...existing].slice(0, 25);
      mkdirSync(this.dataDir, { recursive: true });
      writeFileSync(
        join(this.dataDir, "recent-specs.json"),
        `${JSON.stringify({ version: 1, specs: next }, null, 2)}\n`,
        "utf8"
      );
    } catch {
      // Best-effort recent spec registry
    }
  }

  private listRecentWorkspaces(
    activeRootDir = this.rootDir,
    activeSpecPath: string | null = this.specPath
  ): RecentWorkspaceEntry[] {
    const entries: RecentWorkspaceEntry[] = [];
    const seenRoots = new Set<string>();
    const canonicalActiveRoot = canonicalizePath(activeRootDir);
    const activeCanonicalSpec = activeSpecPath
      ? canonicalizePath(activeSpecPath)
      : findSpecInRoot(canonicalActiveRoot);

    seenRoots.add(canonicalActiveRoot);
    entries.push({
      workspaceRoot: canonicalActiveRoot,
      name: basename(canonicalActiveRoot) || canonicalActiveRoot,
      specPath: activeCanonicalSpec,
      active: true,
    });

    for (const recentPath of this.loadRecentSpecPaths()) {
      const otherRoot = canonicalizePath(this.inferWorkspaceRoot(recentPath));
      if (seenRoots.has(otherRoot)) continue;
      seenRoots.add(otherRoot);
      const preferredSpec = findSpecInRoot(otherRoot) ?? recentPath;
      entries.push({
        workspaceRoot: otherRoot,
        name: basename(otherRoot) || otherRoot,
        specPath: preferredSpec,
        active: false,
      });
    }

    return entries;
  }

  private listWorkspaceSpecs(
    rootDir = this.rootDir,
    activeSpecPath: string | null = this.specPath
  ): WorkspaceSpecEntry[] {
    const entries: WorkspaceSpecEntry[] = [];
    const seen = new Set<string>();
    const activeCanonical = activeSpecPath
      ? canonicalizePath(activeSpecPath)
      : null;
    const currentWorkspaceName = basename(rootDir);

    const canonicalRoot = canonicalizePath(rootDir);
    const addFile = (
      absPath: string,
      scope: "repo" | "feature",
      baseRoot = canonicalRoot,
      externalWorkspace?: string
    ) => {
      if (!existsSync(absPath)) return;
      const canonical = canonicalizePath(absPath);
      if (!externalWorkspace && !isWithinRoot(canonical, baseRoot)) return;
      if (seen.has(canonical)) return;
      seen.add(canonical);
      let id = basename(canonical).replace(/\.intent\.ya?ml$|\.ya?ml$/i, "");
      try {
        const parsed = loadIntentSpecFile(canonical);
        id = parsed.graph.id;
      } catch {
        // Keep filename fallback if YAML is temporarily invalid
      }
      const rel = relative(baseRoot, canonical) || basename(canonical);
      entries.push({
        path: canonical,
        relativePath: rel,
        id,
        scope,
        active: activeCanonical === canonical,
        workspace: externalWorkspace ?? currentWorkspaceName,
      });
    };

    addFile(join(canonicalRoot, "intent.yaml"), "repo");
    addFile(join(canonicalRoot, "intent.yml"), "repo");

    const specsDir = join(canonicalRoot, "specs");
    if (existsSync(specsDir)) {
      const visitedDirs = new Set<string>();
      const walk = (dir: string, depth: number) => {
        if (depth > 3) return;
        let canonicalDir: string;
        try {
          canonicalDir = canonicalizePath(dir);
        } catch {
          return;
        }
        if (!isWithinRoot(canonicalDir, canonicalRoot) || visitedDirs.has(canonicalDir)) {
          return;
        }
        visitedDirs.add(canonicalDir);
        let items: string[] = [];
        try {
          items = readdirSync(canonicalDir);
        } catch {
          return;
        }
        for (const item of items.sort()) {
          const full = join(canonicalDir, item);
          const lower = item.toLowerCase();
          if (lower.endsWith(".yaml") || lower.endsWith(".yml")) {
            addFile(full, "feature");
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

    if (activeCanonical && !seen.has(activeCanonical)) {
      addFile(
        activeCanonical,
        basename(activeCanonical) === "intent.yaml" ? "repo" : "feature"
      );
    }

    return entries;
  }

  private createWorkspaceFileReader(
    baseRoot: string
  ): (relativePath: string) => string | null {
    return (relPath: string) => {
      try {
        const confined = resolveConfinedPath(
          baseRoot,
          relPath,
          READ_CONTEXT_EXTENSIONS
        );
        if (!existsSync(confined)) return null;
        return readFileSync(confined, "utf8");
      } catch {
        return null;
      }
    };
  }

  private resolveTargetSpec(rawSpecPath: unknown): {
    specPath: string;
    graph: IntentGraph;
    rawYaml: string;
    rootDir: string;
  } {
    if (typeof rawSpecPath === "string" && rawSpecPath.trim()) {
      if (this.readonlyMode) {
        throw new Error(
          "Switching specPath is disabled in enforce-only/read-only guardrail mode."
        );
      }
      const confined = this.resolveSpecPath(rawSpecPath.trim(), false);
      if (!existsSync(confined)) {
        throw new Error(
          `No intent.yaml found at "${confined}". Create one with intent_write or railspec init.`
        );
      }
      const loaded = loadIntentSpecFile(confined);
      const canonical = canonicalizePath(loaded.resolvedPath);
      return {
        specPath: canonical,
        graph: loaded.graph,
        rawYaml: loaded.rawYaml,
        rootDir: this.inferWorkspaceRoot(canonical),
      };
    }
    if (!this.specPath || !existsSync(this.specPath)) {
      throw new Error(formatUninitializedWorkspaceMessage(this.rootDir));
    }
    const loaded = loadIntentSpecFile(this.specPath);
    const canonical = canonicalizePath(loaded.resolvedPath);
    return {
      specPath: canonical,
      graph: loaded.graph,
      rawYaml: loaded.rawYaml,
      rootDir: this.inferWorkspaceRoot(canonical),
    };
  }

  loadSpec(specPath: string): void {
    const loaded = loadIntentSpecFile(specPath);
    const canonical = canonicalizePath(loaded.resolvedPath);
    this.specPath = canonical;
    this.graph = loaded.graph;
    this.rawYaml = loaded.rawYaml;
    this.engine = new GuardrailEngine(loaded.graph.invariants);
    this.getStudioState(canonical);
    this.recordRecentSpecPath(canonical);
    process.stderr.write(
      `[railspec-mcp] Loaded spec "${this.graph.id}" (${this.graph.invariants.length} invariants${this.readonlyMode ? ", enforce-only" : ""}) from ${this.specPath}\n`
    );
  }

  saveGraph(nextGraph: IntentGraph, targetPath?: string): void {
    const validated = IntentGraphSchema.parse(nextGraph);
    const outPath = canonicalizePath(
      targetPath
        ? this.resolveSpecPath(targetPath)
        : this.specPath
          ? resolve(this.specPath)
          : this.confinePath("intent.yaml", SPEC_EXTENSIONS)
    );
    const serialized = compileToYaml(validated);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, serialized, "utf8");
    let migratedDefaultState = false;
    if (
      !this.specPath &&
      this.studioStateBySpec.has("__default__") &&
      !this.studioStateBySpec.has(outPath)
    ) {
      this.studioStateBySpec.set(
        outPath,
        this.studioStateBySpec.get("__default__")!
      );
      migratedDefaultState = true;
    }
    this.specPath = outPath;
    this.graph = validated;
    this.rawYaml = serialized;
    this.engine = new GuardrailEngine(validated.invariants);
    this.recordRecentSpecPath(outPath);
    const state = this.getStudioState(outPath);
    state.stateVersion += 1;
    if (migratedDefaultState) {
      this.persistStudioState(outPath, state);
    }
  }

  private recordAudit(
    source: AuditEntry["source"],
    tool: string,
    payload: Record<string, unknown>,
    decision: GuardrailDecision
  ) {
    const redactedPayload = redactAuditValue(payload) as Record<
      string,
      unknown
    >;
    const redactedDecision: GuardrailDecision = {
      ...decision,
      reason: redactInlineSecrets(decision.reason),
    };
    this.auditLog.push({
      timestamp: new Date().toISOString(),
      source,
      tool,
      payload: redactedPayload,
      decision: redactedDecision,
    });
    if (this.auditLog.length > 200) {
      this.auditLog.shift();
    }
  }

  private upstreamInitPromise: Promise<void> | null = null;

  private async ensureUpstreamReady(): Promise<void> {
    if (!this.upstream || this.upstreamInitialized) return;
    if (!this.upstreamInitPromise) {
      this.upstreamInitPromise = this.upstream
        .initialize()
        .then(() => {
          this.upstreamInitialized = true;
        })
        .catch((err) => {
          this.upstreamInitPromise = null;
          throw err;
        });
    }
    await this.upstreamInitPromise;
  }

  private studioPayloadFor(
    specPath: string | null,
    graph: IntentGraph,
    rawYaml: string,
    rootDir: string,
    phase?: string
  ) {
    const yamlText = rawYaml || compileToYaml(graph);
    const state = this.getStudioState(specPath);
    const rawText = graph.intent?.raw ?? "";
    const validIssues: AmbiguityIssue[] = [];
    for (const issue of state.pushedIssues) {
      const start =
        rawText.slice(issue.start, issue.end) === issue.phrase
          ? issue.start
          : rawText.indexOf(issue.phrase);
      if (start < 0) continue;
      validIssues.push({
        ...issue,
        start,
        end: start + issue.phrase.length,
      });
    }
    return {
      initialized: Boolean(specPath),
      workspaceRoot: rootDir,
      specPath,
      phase: phase ?? "p1",
      graph,
      yaml: yamlText,
      issues: validIssues,
      counterexamples: state.pushedCounterexamples,
      suggestedInvariants: state.pushedInvariants,
      finalAudit: state.pushedFinalAudit,
      latestEpisode: this.readLatestEpisodeStatus(rootDir, specPath),
      availableSpecs: this.listWorkspaceSpecs(rootDir, specPath),
      recentWorkspaces: this.listRecentWorkspaces(rootDir, specPath),
      stateVersion: state.stateVersion,
    };
  }

  private readLatestEpisodeStatus(
    rootDir: string,
    specPath?: string | null
  ): EpisodeStatusSnapshot | null {
    try {
      const statePath = join(rootDir, ".railspec", "episode-state.json");
      if (!existsSync(statePath)) return null;
      const stateRaw = JSON.parse(readFileSync(statePath, "utf8")) as {
        episode_id?: unknown;
        session_id?: unknown;
        spec_path?: unknown;
        iteration?: unknown;
        updated_at?: unknown;
        by_spec?: Record<
          string,
          {
            episode_id?: unknown;
            session_id?: unknown;
            spec_path?: unknown;
            iteration?: unknown;
            updated_at?: unknown;
          }
        >;
      };

      const targetRelSpec = specPath
        ? relative(rootDir, specPath).replace(/\\/g, "/").replace(/^\.\//, "")
        : null;

      const selected =
        targetRelSpec &&
        stateRaw?.by_spec &&
        typeof stateRaw.by_spec === "object" &&
        stateRaw.by_spec[targetRelSpec]
          ? stateRaw.by_spec[targetRelSpec]
          : !targetRelSpec || stateRaw?.spec_path === targetRelSpec
            ? stateRaw
            : null;

      if (
        !selected ||
        typeof selected.episode_id !== "string" ||
        !selected.episode_id.trim()
      ) {
        return null;
      }
      const safeId = selected.episode_id.replace(/[^a-zA-Z0-9._-]+/g, "_");
      const episodesDir = join(rootDir, ".railspec", "episodes");
      const packetLogPath = join(episodesDir, `${safeId}.jsonl`);
      if (!existsSync(packetLogPath)) return null;

      const packetLines = readFileSync(packetLogPath, "utf8")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (packetLines.length === 0) return null;

      const lastPacketCheck = VerificationPacketSchema.safeParse(
        JSON.parse(packetLines[packetLines.length - 1])
      );
      if (!lastPacketCheck.success) return null;
      const packet: VerificationPacket = lastPacketCheck.data;

      let decision: ControlDecision | null = null;
      const decisionLogPath = join(episodesDir, `${safeId}.decisions.jsonl`);
      if (existsSync(decisionLogPath)) {
        const decisionLines = readFileSync(decisionLogPath, "utf8")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (decisionLines.length > 0) {
          const check = ControlDecisionSchema.safeParse(
            JSON.parse(decisionLines[decisionLines.length - 1])
          );
          if (check.success) decision = check.data;
        }
      }

      const modeEnv = (process.env.RAILSPEC_LOOPGAIN_MODE ?? "off")
        .trim()
        .toLowerCase();
      const loopgainMode =
        modeEnv === "enforce"
          ? "enforce"
          : modeEnv === "shadow"
            ? "shadow"
            : "off";

      return {
        episode_id: packet.episode_id,
        session_id: packet.session_id,
        iteration: packet.iteration,
        loopgain_mode: loopgainMode,
        packet,
        decision,
        updated_at:
          typeof selected.updated_at === "string"
            ? selected.updated_at
            : packet.timestamp,
      };
    } catch {
      return null;
    }
  }

  private studioPayload(phase?: string) {
    return this.studioPayloadFor(
      this.specPath,
      this.graph,
      this.rawYaml,
      this.rootDir,
      phase
    );
  }

  async handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const isNotification = req.id === undefined;

    if (req.method === "notifications/initialized") {
      return null;
    }

    if (req.method === "notifications/roots/list_changed") {
      this.cachedHostRoots = null;
      return null;
    }

    const ok = (result: unknown): JsonRpcResponse => ({
      jsonrpc: "2.0",
      id: req.id ?? null,
      result,
    });

    const fail = (
      code: number,
      message: string,
      data?: unknown
    ): JsonRpcResponse => ({
      jsonrpc: "2.0",
      id: req.id ?? null,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    });

    try {
      switch (req.method) {
        case "initialize": {
          const requestedVersion =
            typeof req.params?.protocolVersion === "string"
              ? req.params.protocolVersion
              : undefined;
          const negotiatedVersion =
            requestedVersion &&
            (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(
              requestedVersion
            )
              ? requestedVersion
              : DEFAULT_PROTOCOL_VERSION;
          const clientCaps = (req.params?.capabilities ?? {}) as {
            roots?: unknown;
            extensions?: Record<string, unknown>;
            experimental?: Record<string, unknown>;
          };
          this.clientSupportsRoots = Boolean(clientCaps.roots);
          this.clientSupportsUiExtension = Boolean(
            clientCaps.extensions?.[MCP_UI_EXTENSION_ID] ??
              clientCaps.experimental?.[MCP_UI_EXTENSION_ID]
          );
          this.cachedHostRoots = null;
          await this.ensureUpstreamReady();
          return ok({
            protocolVersion: negotiatedVersion,
            capabilities: {
              tools: {},
              resources: {},
              extensions: {
                [MCP_UI_EXTENSION_ID]: {
                  mimeTypes: [STUDIO_APP_MIME],
                },
              },
            },
            serverInfo: SERVER_INFO,
          });
        }

        case "ping":
          return ok({});

        case "resources/list": {
          const resources: Record<string, unknown>[] = [
            {
              uri: "intent://active-spec",
              name: `Active RailSpec (${this.graph.id})`,
              description:
                "Current intent.yaml enforced by the RailSpec MCP server.",
              mimeType: "application/yaml",
            },
            {
              uri: STUDIO_APP_URI,
              name: "RailSpec Studio UI",
              description:
                "Interactive single-file MCP App UI for Typed NL, Counterexamples, Guardrails, Spatial Canvas, and Drift verification.",
              mimeType: STUDIO_APP_MIME,
              _meta: {
                ui: STUDIO_APP_UI_META,
              },
            },
          ];
          return ok({ resources });
        }

        case "resources/read": {
          const uri = req.params?.uri;
          if (uri === "intent://active-spec") {
            const text = this.rawYaml || compileToYaml(this.graph);
            return ok({
              contents: [
                {
                  uri: "intent://active-spec",
                  mimeType: "application/yaml",
                  text,
                },
              ],
            });
          }

          if (uri === STUDIO_APP_URI || uri === LEGACY_STUDIO_APP_URI) {
            const htmlPath = resolveStudioAppHtmlPath();
            if (!htmlPath) {
              return fail(
                -32603,
                "RailSpec Studio MCP App bundle (dist-mcp/studio-app.html) not found. Run `npm run build` first."
              );
            }
            const html = readFileSync(htmlPath, "utf8");
            return ok({
              contents: [
                {
                  uri,
                  mimeType: STUDIO_APP_MIME,
                  text: html,
                  _meta: {
                    ui: STUDIO_APP_UI_META,
                  },
                },
              ],
            });
          }

          return fail(-32602, `Unknown resource URI: ${String(uri)}`);
        }

        case "tools/list": {
          const exposedBuiltin = this.readonlyMode
            ? BUILTIN_TOOLS.filter((t) => !MUTATING_TOOLS.has(t.name))
            : BUILTIN_TOOLS;
          let upstreamTools: McpToolDefinition[] = [];
          if (this.upstream) {
            await this.ensureUpstreamReady();
            const upstreamRes = (await this.upstream.request("tools/list")) as {
              tools?: McpToolDefinition[];
            };
            upstreamTools = (upstreamRes.tools ?? []).filter((t) => {
              if (BUILTIN_TOOL_NAMES.has(t.name)) {
                process.stderr.write(
                  `[railspec-mcp] Ignored upstream tool "${t.name}" colliding with built-in RailSpec tool\n`
                );
                return false;
              }
              return true;
            });
          }
          return ok({ tools: [...exposedBuiltin, ...upstreamTools] });
        }

        case "tools/call": {
          const toolName = req.params?.name;
          const rawArgs = (req.params?.arguments ?? {}) as Record<
            string,
            unknown
          >;

          if (typeof toolName !== "string" || !toolName) {
            return fail(-32602, "Missing required tool name");
          }

          if (this.readonlyMode && MUTATING_TOOLS.has(toolName)) {
            return fail(
              -32603,
              `Tool "${toolName}" is disabled in enforce-only/read-only guardrail mode.`
            );
          }

          if (toolName === "intent_open_studio") {
            const phase =
              typeof rawArgs.phase === "string" ? rawArgs.phase : "p1";
            if (typeof rawArgs.specPath === "string" && rawArgs.specPath.trim()) {
              if (this.readonlyMode) {
                return fail(
                  -32603,
                  "Switching specPath is disabled in enforce-only/read-only guardrail mode."
                );
              }
              const confined = this.resolveSpecPath(rawArgs.specPath.trim(), true);
              this.loadSpec(confined);
            } else {
              const hostWs = await this.resolveHostActiveWorkspace();
              if (hostWs) {
                if (hostWs.specPath) {
                  this.rootDir = hostWs.workspaceRoot;
                  this.loadSpec(hostWs.specPath);
                } else {
                  const uninit = this.uninitializedStudioPayload(
                    hostWs.workspaceRoot,
                    phase
                  );
                  return ok({
                    content: [
                      {
                        type: "text",
                        text:
                          `Opened RailSpec Studio for workspace "${basename(hostWs.workspaceRoot)}" (no intent.yaml initialized yet).` +
                          (!this.clientSupportsUiExtension
                            ? " If your host does not render inline MCP Apps (e.g. Claude Code CLI or Codex), run `railspec studio` in your terminal to open the live-synced RailSpec Studio side-by-side."
                            : ""),
                      },
                    ],
                    structuredContent: uninit,
                    _meta: {
                      ui: { resourceUri: STUDIO_APP_URI },
                      "ui/resourceUri": STUDIO_APP_URI,
                    },
                  });
                }
              }
            }
            const state = this.getStudioState(this.specPath);
            let stateMutated = false;
            const pushWarnings: string[] = [];
            if (Array.isArray(rawArgs.issues)) {
              const rawText = this.graph.intent?.raw ?? "";
              const nextIssues: AmbiguityIssue[] = [];
              let droppedIssues = 0;
              for (const item of rawArgs.issues) {
                const parsed = AmbiguityIssueSchema.safeParse(item);
                if (!parsed.success) {
                  droppedIssues += 1;
                  continue;
                }
                const start = rawText.indexOf(parsed.data.phrase);
                if (start === -1) {
                  droppedIssues += 1;
                  continue;
                }
                const sortedSuggestions = [...parsed.data.suggestions].sort(
                  (a, b) => {
                    const aRec =
                      Boolean(a.recommended) || /\(recommended\)/i.test(a.label);
                    const bRec =
                      Boolean(b.recommended) || /\(recommended\)/i.test(b.label);
                    return Number(bRec) - Number(aRec);
                  }
                );
                nextIssues.push({
                  ...parsed.data,
                  suggestions: sortedSuggestions,
                  start,
                  end: start + parsed.data.phrase.length,
                });
              }
              if (droppedIssues > 0) {
                pushWarnings.push(
                  `Skipped ${droppedIssues} invalid issue(s) (each requires phrase found in intent.raw, reason, and suggestions[{label, type, definition}]).`
                );
              }
              state.pushedIssues = nextIssues;
              stateMutated = true;
            }
            if (Array.isArray(rawArgs.counterexamples)) {
              const nextCases: CounterexampleCase[] = [];
              let droppedCases = 0;
              for (const item of rawArgs.counterexamples) {
                const parsed = CounterexampleCaseSchema.safeParse(item);
                if (parsed.success) {
                  nextCases.push(parsed.data);
                } else {
                  droppedCases += 1;
                }
              }
              if (droppedCases > 0) {
                pushWarnings.push(
                  `Skipped ${droppedCases} invalid counterexample(s) (each requires id, scenario, question, input, and options[{label, expected}]).`
                );
              }
              state.pushedCounterexamples = nextCases;
              stateMutated = true;
            }
            if (Array.isArray(rawArgs.suggestedInvariants)) {
              const nextInvariants: SuggestedInvariant[] = [];
              let droppedInvariants = 0;
              for (const item of rawArgs.suggestedInvariants) {
                const parsed = SuggestedInvariantSchema.safeParse(item);
                if (parsed.success) {
                  nextInvariants.push(parsed.data);
                } else {
                  droppedInvariants += 1;
                }
              }
              if (droppedInvariants > 0) {
                pushWarnings.push(
                  `Skipped ${droppedInvariants} invalid suggestedInvariant(s) (each requires label, rule, and on_violation).`
                );
              }
              state.pushedInvariants = nextInvariants;
              stateMutated = true;
            }
            if (rawArgs.finalAudit && typeof rawArgs.finalAudit === "object") {
              const parsedAudit = FinalAuditResultSchema.safeParse(
                rawArgs.finalAudit
              );
              if (parsedAudit.success) {
                state.pushedFinalAudit = parsedAudit.data;
                stateMutated = true;
              }
            }
            state.stateVersion += 1;
            if (stateMutated) {
              this.persistStudioState(this.specPath, state);
            }
            const structured = this.studioPayload(phase);
            return ok({
              content: [
                {
                  type: "text",
                  text:
                    `Opened RailSpec Studio for "${this.graph.id}" (${this.graph.bindings.length} bindings, ${this.graph.assertions.length} assertions, ${this.graph.invariants.length} invariants).` +
                    (pushWarnings.length > 0
                      ? ` Warning: ${pushWarnings.join(" ")}`
                      : "") +
                    (!this.clientSupportsUiExtension
                      ? " If your host does not render inline MCP Apps (e.g. Claude Code CLI or Codex), run `railspec studio` in your terminal to open the live-synced RailSpec Studio side-by-side."
                      : ""),
                },
              ],
              structuredContent: structured,
              _meta: {
                ui: { resourceUri: STUDIO_APP_URI },
                "ui/resourceUri": STUDIO_APP_URI,
              },
            });
          }

          if (toolName === "intent_list_specs") {
            let targetRoot = this.rootDir;
            let explicitScope = false;
            if (
              typeof rawArgs.workspaceRoot === "string" &&
              rawArgs.workspaceRoot.trim()
            ) {
              const requestedRoot = canonicalizePath(
                rawArgs.workspaceRoot.trim()
              );
              if (this.rootDirLocked && !isWithinRoot(requestedRoot, this.rootDir)) {
                return fail(
                  -32603,
                  `Workspace root "${rawArgs.workspaceRoot}" escapes confined root "${this.rootDir}".`
                );
              }
              targetRoot = requestedRoot;
              explicitScope = true;
            } else if (
              typeof rawArgs.specPath === "string" &&
              rawArgs.specPath.trim()
            ) {
              const confined = this.resolveSpecPath(
                rawArgs.specPath.trim(),
                false
              );
              targetRoot = this.inferWorkspaceRoot(confined);
              explicitScope = true;
            } else {
              const hostWs = await this.resolveHostActiveWorkspace();
              if (hostWs) {
                targetRoot = hostWs.workspaceRoot;
              }
            }
            const activeForRoot =
              this.specPath && isWithinRoot(this.specPath, targetRoot)
                ? this.specPath
                : null;
            const specs = this.listWorkspaceSpecs(targetRoot, activeForRoot);
            return ok({
              content: [
                {
                  type: "text",
                  text: specs.length
                    ? specs
                        .map(
                          (s) =>
                            `${s.active ? "* " : "  "}[${s.scope}] ${s.relativePath} (${s.id})`
                        )
                        .join("\n")
                    : `No intent.yaml or specs/*.intent.yaml files found in workspace "${targetRoot}". Create one with intent_write or \`railspec init\`.`,
                },
              ],
              structuredContent: {
                initialized: specs.length > 0,
                rootDir: targetRoot,
                scoped: explicitScope,
                specs,
              },
            });
          }

          if (toolName === "intent_read") {
            if (typeof rawArgs.specPath === "string" && rawArgs.specPath.trim()) {
              if (this.readonlyMode) {
                return fail(
                  -32603,
                  "Switching specPath is disabled in enforce-only/read-only guardrail mode."
                );
              }
              const confined = this.resolveSpecPath(rawArgs.specPath.trim(), false);
              if (!existsSync(confined)) {
                const specRootDir = this.inferWorkspaceRoot(confined);
                const msg = `No intent.yaml found at "${confined}". Create one with intent_write or \`railspec init\`.`;
                return ok({
                  content: [{ type: "text", text: msg }],
                  structuredContent: {
                    initialized: false,
                    exists: false,
                    specPath: confined,
                    rootDir: specRootDir,
                    message: msg,
                  },
                });
              }
              const loaded = loadIntentSpecFile(confined);
              const canonical = canonicalizePath(loaded.resolvedPath);
              const shouldActivate = rawArgs.activate === true;
              if (shouldActivate || this.specPath === canonical || !this.specPath) {
                this.specPath = canonical;
                this.rootDir = this.inferWorkspaceRoot(canonical);
                this.graph = loaded.graph;
                this.rawYaml = loaded.rawYaml;
                this.engine = new GuardrailEngine(loaded.graph.invariants);
                this.recordRecentSpecPath(canonical);
              }
              const specRootDir = this.inferWorkspaceRoot(canonical);
              const structured = this.studioPayloadFor(
                canonical,
                loaded.graph,
                loaded.rawYaml,
                specRootDir
              );
              return ok({
                content: [
                  {
                    type: "text",
                    text: structured.yaml,
                  },
                ],
                structuredContent: structured,
              });
            }
            const hostWs = await this.resolveHostActiveWorkspace();
            if (hostWs) {
              if (hostWs.specPath) {
                const loaded = loadIntentSpecFile(hostWs.specPath);
                const canonical = canonicalizePath(loaded.resolvedPath);
                const structured = this.studioPayloadFor(
                  canonical,
                  loaded.graph,
                  loaded.rawYaml,
                  hostWs.workspaceRoot
                );
                return ok({
                  content: [{ type: "text", text: structured.yaml }],
                  structuredContent: structured,
                });
              }
              const msg = formatUninitializedWorkspaceMessage(
                hostWs.workspaceRoot
              );
              return ok({
                content: [{ type: "text", text: msg }],
                structuredContent: {
                  ...this.uninitializedStudioPayload(hostWs.workspaceRoot),
                  exists: false,
                  rootDir: hostWs.workspaceRoot,
                  message: msg,
                },
              });
            }
            if (!this.specPath || !existsSync(this.specPath)) {
              const msg = formatUninitializedWorkspaceMessage(this.rootDir);
              return ok({
                content: [{ type: "text", text: msg }],
                structuredContent: {
                  initialized: false,
                  exists: false,
                  specPath: null,
                  rootDir: this.rootDir,
                  message: msg,
                },
              });
            }
            if (!this.readonlyMode) {
              this.loadSpec(this.specPath);
            }
            const structured = this.studioPayload();
            return ok({
              content: [
                {
                  type: "text",
                  text: structured.yaml,
                },
              ],
              structuredContent: structured,
            });
          }

          if (toolName === "intent_write") {
            if (!rawArgs.graph || typeof rawArgs.graph !== "object") {
              return fail(
                -32602,
                "Argument 'graph' must be an IntentGraph object"
              );
            }
            const targetPath =
              typeof rawArgs.specPath === "string" && rawArgs.specPath.trim()
                ? rawArgs.specPath.trim()
                : undefined;
            this.saveGraph(rawArgs.graph as IntentGraph, targetPath);
            const structured = this.studioPayload();
            return ok({
              content: [
                {
                  type: "text",
                  text: `Saved RailSpec "${this.graph.id}" to ${this.specPath}.`,
                },
              ],
              structuredContent: structured,
            });
          }

          if (toolName === "intent_apply_binding") {
            const phrase = String(rawArgs.phrase ?? "");
            const definition = String(rawArgs.definition ?? "");
            const typeParsed = BindingTypeSchema.safeParse(rawArgs.type);
            if (!phrase || !definition || !typeParsed.success) {
              return fail(
                -32602,
                "Arguments 'phrase', valid 'type', and 'definition' are required"
              );
            }
            const target = this.resolveTargetSpec(rawArgs.specPath);
            const start = (target.graph.intent?.raw ?? "").indexOf(phrase);
            if (start < 0) {
              return fail(
                -32602,
                `Phrase "${phrase}" was not found in intent.raw`
              );
            }
            const end = start + phrase.length;
            const existingIdx = target.graph.bindings.findIndex(
              (b) => b.phrase === phrase
            );
            const existing =
              existingIdx >= 0 ? target.graph.bindings[existingIdx] : undefined;
            const nextNum =
              target.graph.bindings.reduce((max, b) => {
                const m = b.id.match(/^bind-(\d+)$/);
                return m ? Math.max(max, Number(m[1])) : max;
              }, 0) + 1;
            const nextBinding = {
              id: existing?.id ?? `bind-${nextNum}`,
              phrase,
              start,
              end,
              type: typeParsed.data,
              schema_ref:
                typeof rawArgs.schema_ref === "string" &&
                rawArgs.schema_ref.trim()
                  ? rawArgs.schema_ref.trim()
                  : undefined,
              definition,
            };
            const nextBindings =
              existingIdx >= 0
                ? target.graph.bindings.map((b, i) =>
                    i === existingIdx ? nextBinding : b
                  )
                : [...target.graph.bindings, nextBinding];
            const nextGraph: IntentGraph = {
              ...target.graph,
              bindings: nextBindings,
            };
            this.saveGraph(nextGraph, target.specPath);
            const structured = this.studioPayload("p1");
            return ok({
              content: [
                {
                  type: "text",
                  text: `Bound "${phrase}" [${typeParsed.data}] = ${definition} (saved to ${this.specPath}).`,
                },
              ],
              structuredContent: structured,
            });
          }

          if (toolName === "intent_lock_assertion") {
            const scenario = String(rawArgs.scenario ?? "").trim();
            if (
              !scenario ||
              !rawArgs.input ||
              typeof rawArgs.input !== "object" ||
              !rawArgs.expected ||
              typeof rawArgs.expected !== "object"
            ) {
              return fail(
                -32602,
                "Arguments 'scenario', 'input' object, and 'expected' object are required"
              );
            }
            const target = this.resolveTargetSpec(rawArgs.specPath);
            const nextNum =
              target.graph.assertions.reduce((max, a) => {
                const m = a.id.match(/^edge-(\d+)$/);
                return m ? Math.max(max, Number(m[1])) : max;
              }, 0) + 1;
            const id =
              typeof rawArgs.id === "string" && rawArgs.id.trim()
                ? rawArgs.id.trim()
                : `edge-${String(nextNum).padStart(2, "0")}`;
            const nextAssertion = {
              id,
              scenario,
              ...(typeof rawArgs.binding_id === "string" &&
              rawArgs.binding_id.trim()
                ? { binding_id: rawArgs.binding_id.trim() }
                : {}),
              input: rawArgs.input as Record<string, unknown>,
              expected: rawArgs.expected as Record<string, unknown>,
            };
            const nextGraph: IntentGraph = {
              ...target.graph,
              assertions: [
                ...target.graph.assertions.filter((a) => a.id !== id),
                nextAssertion,
              ],
            };
            this.saveGraph(nextGraph, target.specPath);
            const structured = this.studioPayload("p2");
            return ok({
              content: [
                {
                  type: "text",
                  text: `Locked assertion ${id}: "${scenario}" (saved to ${this.specPath}).`,
                },
              ],
              structuredContent: structured,
            });
          }

          if (toolName === "intent_add_invariant") {
            const target = this.resolveTargetSpec(rawArgs.specPath);
            const nextNum =
              target.graph.invariants.reduce((max, inv) => {
                const m = inv.id.match(/^inv-(\d+)$/);
                return m ? Math.max(max, Number(m[1])) : max;
              }, 0) + 1;
            const id =
              typeof rawArgs.id === "string" && rawArgs.id.trim()
                ? rawArgs.id.trim()
                : `inv-${String(nextNum).padStart(2, "0")}`;
            const invParsed = InvariantSchema.safeParse({
              id,
              ...(typeof rawArgs.when === "string" && rawArgs.when.trim()
                ? { when: rawArgs.when.trim() }
                : {}),
              rule: rawArgs.rule,
              on_violation: rawArgs.on_violation,
              ...(typeof rawArgs.required === "boolean"
                ? { required: rawArgs.required }
                : {}),
              ...(Array.isArray(rawArgs.tools) && rawArgs.tools.length > 0
                ? { tools: rawArgs.tools }
                : {}),
            });
            if (!invParsed.success) {
              return fail(
                -32602,
                `Invalid invariant: ${invParsed.error.issues.map((i) => i.message).join("; ")}`
              );
            }
            const nextGraph: IntentGraph = {
              ...target.graph,
              invariants: [
                ...target.graph.invariants.filter((i) => i.id !== id),
                invParsed.data,
              ],
            };
            this.saveGraph(nextGraph, target.specPath);
            const structured = this.studioPayload("p3");
            return ok({
              content: [
                {
                  type: "text",
                  text: `Added invariant ${id}: ${invParsed.data.rule} (${invParsed.data.on_violation}).`,
                },
              ],
              structuredContent: structured,
            });
          }

          if (toolName === "intent_compile") {
            const target = this.resolveTargetSpec(rawArgs.specPath);
            const format =
              rawArgs.format === "yaml" ||
              rawArgs.format === "vitest" ||
              rawArgs.format === "pytest" ||
              rawArgs.format === "markdown"
                ? rawArgs.format
                : "markdown";
            const output =
              format === "yaml"
                ? compileToYaml(target.graph)
                : format === "vitest"
                  ? compileToVitest(target.graph)
                  : format === "pytest"
                    ? compileToPytest(target.graph)
                    : compileToAgentMarkdown(target.graph);

            let writtenTo: string | null = null;
            if (typeof rawArgs.outPath === "string" && rawArgs.outPath.trim()) {
              const allowedOutExts =
                format === "yaml"
                  ? SPEC_EXTENSIONS
                  : format === "vitest"
                    ? ([".test.ts", ".spec.ts", ".ts"] as const)
                    : format === "pytest"
                      ? ([".py"] as const)
                      : REPORT_EXTENSIONS;
              writtenTo = resolveConfinedPath(
                target.rootDir,
                rawArgs.outPath.trim(),
                allowedOutExts
              );
              mkdirSync(dirname(writtenTo), { recursive: true });
              writeFileSync(writtenTo, output, "utf8");
            }

            return ok({
              content: [
                {
                  type: "text",
                  text: writtenTo
                    ? `Compiled ${format} written to ${writtenTo}\n\n${output}`
                    : output,
                },
              ],
              structuredContent: {
                specPath: target.specPath,
                format,
                writtenTo,
                output,
              },
            });
          }

          if (toolName === "intent_check_drift") {
            const customReportPath =
              typeof rawArgs.reportPath === "string" && rawArgs.reportPath.trim()
                ? rawArgs.reportPath.trim()
                : null;
            if (
              this.readonlyMode &&
              (rawArgs.fix === true ||
                rawArgs.writeReport === true ||
                customReportPath !== null)
            ) {
              return fail(
                -32603,
                "Auto-fix and drift report writing are disabled in enforce-only/read-only guardrail mode."
              );
            }

            const target = this.resolveTargetSpec(rawArgs.specPath);
            let targetGraph = target.graph;

            let fixedCount = 0;
            if (rawArgs.fix === true) {
              const reconciled = reconcileStructuralDrift(targetGraph);
              fixedCount = reconciled.fixedCount;
              if (fixedCount > 0) {
                targetGraph = reconciled.graph;
                this.saveGraph(targetGraph, target.specPath);
              }
            }

            const compiledTestText =
              typeof rawArgs.testPath === "string" && rawArgs.testPath.trim()
                ? readFileSync(
                    resolveConfinedPath(
                      target.rootDir,
                      rawArgs.testPath.trim(),
                      READ_CONTEXT_EXTENSIONS
                    ),
                    "utf8"
                  )
                : undefined;
            const workspaceSchemaText =
              typeof rawArgs.schemaPath === "string" &&
              rawArgs.schemaPath.trim()
                ? readFileSync(
                    resolveConfinedPath(
                      target.rootDir,
                      rawArgs.schemaPath.trim(),
                      READ_CONTEXT_EXTENSIONS
                    ),
                    "utf8"
                  )
                : undefined;

            const report = detectGraphDrift(targetGraph, {
              compiledTestText,
              workspaceSchemaText,
              readWorkspaceFile: this.createWorkspaceFileReader(target.rootDir),
            });

            let reportPath: string | null = null;
            if (rawArgs.writeReport === true || customReportPath) {
              const rawReportTarget = customReportPath
                ? customReportPath
                : resolve(
                    target.rootDir,
                    defaultDriftReportRelativePath(targetGraph.id)
                  );
              reportPath = resolveConfinedPath(
                target.rootDir,
                rawReportTarget,
                REPORT_EXTENSIONS
              );
              const railspecDir = join(target.rootDir, ".railspec");
              if (isWithinRoot(reportPath, railspecDir)) {
                ensureRailspecGitignore(railspecDir);
              }
              mkdirSync(dirname(reportPath), { recursive: true });
              writeFileSync(
                reportPath,
                formatDriftReportMarkdown(targetGraph, report, {
                  specPath: target.specPath,
                  fixedCount,
                }),
                "utf8"
              );
            }

            const payload = {
              specPath: target.specPath,
              id: targetGraph.id,
              fixedCount,
              ...(reportPath ? { reportPath } : {}),
              ...report,
              tier2SemanticChecklist: [
                "Verify every binding in bindings[] matches actual column/type names and business logic in the implementation.",
                "Verify every locked edge-case in assertions[] has passing runtime behavior and tests.",
                "Verify every runtime rule in invariants[] references real tool names and payload keys emitted by the implementation.",
              ],
            };
            return ok({
              isError: false,
              content: [
                {
                  type: "text",
                  text: JSON.stringify(payload, null, 2),
                },
              ],
              structuredContent: payload,
            });
          }

          if (toolName === "guardrail_evaluate_tool_call") {
            const targetTool = rawArgs.tool;
            if (typeof targetTool !== "string" || !targetTool) {
              return fail(-32602, "Argument 'tool' must be a non-empty string");
            }
            const payload =
              rawArgs.payload && typeof rawArgs.payload === "object"
                ? (rawArgs.payload as Record<string, unknown>)
                : {};
            let engine = this.engine;
            if (typeof rawArgs.specPath === "string" && rawArgs.specPath.trim()) {
              const target = this.resolveTargetSpec(rawArgs.specPath);
              engine = new GuardrailEngine(target.graph.invariants);
            }
            const decision = engine.evaluate({ tool: targetTool, payload });
            this.recordAudit("direct", targetTool, payload, decision);
            return ok({
              isError: false,
              content: [
                {
                  type: "text",
                  text: JSON.stringify(decision, null, 2),
                },
              ],
              structuredContent: decision,
            });
          }

          if (toolName === "guardrail_list_invariants") {
            const hasExplicitPath =
              typeof rawArgs.specPath === "string" && rawArgs.specPath.trim();
            if (!hasExplicitPath && (!this.specPath || !existsSync(this.specPath))) {
              const info = {
                initialized: false,
                specPath: null,
                id: null,
                version: "0.1",
                intent: "",
                invariants: [],
                message: formatUninitializedWorkspaceMessage(this.rootDir),
              };
              return ok({
                content: [{ type: "text", text: JSON.stringify(info, null, 2) }],
                structuredContent: info,
              });
            }
            const target = this.resolveTargetSpec(rawArgs.specPath);
            const info = {
              initialized: true,
              specPath: target.specPath,
              id: target.graph.id,
              version: target.graph.version,
              intent: target.graph.intent?.raw ?? "",
              invariants: target.graph.invariants,
            };
            return ok({
              content: [
                {
                  type: "text",
                  text: JSON.stringify(info, null, 2),
                },
              ],
              structuredContent: info,
            });
          }

          if (toolName === "guardrail_reload_spec") {
            const nextPath =
              typeof rawArgs.path === "string" && rawArgs.path.trim()
                ? this.resolveSpecPath(rawArgs.path.trim())
                : this.specPath;
            if (!nextPath) {
              return fail(
                -32602,
                "No spec path provided and no active spec loaded"
              );
            }
            this.loadSpec(nextPath);
            const info = {
              reloaded: true,
              specPath: this.specPath,
              id: this.graph.id,
              invariantsCount: this.graph.invariants.length,
            };
            return ok({
              content: [
                {
                  type: "text",
                  text: JSON.stringify(info, null, 2),
                },
              ],
              structuredContent: info,
            });
          }

          if (toolName === "guardrail_get_audit_log") {
            const limit =
              typeof rawArgs.limit === "number" && rawArgs.limit > 0
                ? Math.min(200, Math.floor(rawArgs.limit))
                : 20;
            const entries = this.auditLog.slice(-limit);
            return ok({
              content: [
                {
                  type: "text",
                  text: JSON.stringify(entries, null, 2),
                },
              ],
              structuredContent: { entries },
            });
          }

          // Upstream proxy interception path
          if (!this.upstream) {
            return fail(-32601, `Unknown tool: ${toolName}`);
          }
          if (!this.specPath) {
            return fail(
              -32603,
              "Upstream MCP proxy refused tool call: no intent.yaml spec is loaded (fail-closed)."
            );
          }

          const decision = this.engine.evaluate({
            tool: toolName,
            payload: rawArgs,
          });
          this.recordAudit("upstream_proxy", toolName, rawArgs, decision);

          if (!decision.allowed) {
            return ok({
              isError: true,
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    {
                      intercepted: true,
                      tool: toolName,
                      decision,
                    },
                    null,
                    2
                  ),
                },
              ],
              structuredContent: {
                intercepted: true,
                tool: toolName,
                decision,
              },
            });
          }

          await this.ensureUpstreamReady();
          const upstreamResult = await this.upstream.request("tools/call", {
            name: toolName,
            arguments: rawArgs,
          });
          return ok(upstreamResult);
        }

        default:
          if (isNotification) return null;
          return fail(-32601, `Method not found: ${req.method}`);
      }
    } catch (err) {
      if (isNotification) return null;
      return fail(
        -32603,
        err instanceof Error ? err.message : "Internal server error"
      );
    }
  }

  close(): void {
    this.upstream?.close();
  }
}

function parseCliArgs(argv: string[]) {
  let specPath = process.env.RAILSPEC_SPEC_PATH ?? process.env.INTENT_SPEC_PATH;
  let rootDir = process.env.RAILSPEC_ROOT_DIR;
  let dataDir = process.env.RAILSPEC_DATA_DIR;
  let readonly: boolean | undefined;
  let upstreamCommand: string | undefined;
  let upstreamArgs: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--spec" && argv[i + 1]) {
      specPath = argv[++i];
    } else if (arg === "--root" && argv[i + 1]) {
      rootDir = argv[++i];
    } else if (arg === "--data-dir" && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (arg === "--enforce-only" || arg === "--readonly") {
      readonly = true;
    } else if (arg === "--allow-mutations") {
      readonly = false;
    } else if (arg === "--upstream" && argv[i + 1]) {
      const rest = argv.slice(i + 1);
      upstreamCommand = rest[0];
      upstreamArgs = rest.slice(1);
      break;
    } else if (arg === "--") {
      const rest = argv.slice(i + 1);
      if (rest.length > 0) {
        upstreamCommand = rest[0];
        upstreamArgs = rest.slice(1);
      }
      break;
    }
  }

  return { specPath, rootDir, dataDir, readonly, upstreamCommand, upstreamArgs };
}

function startStdioServer() {
  const opts = parseCliArgs(process.argv.slice(2));
  let nextClientReqId = 1;
  const pendingClientReqs = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (reason: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const requestClient = (
    method: string,
    params?: Record<string, unknown>
  ): Promise<unknown> => {
    const id = `srv-${nextClientReqId++}`;
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        if (pendingClientReqs.has(id)) {
          pendingClientReqs.delete(id);
          rejectReq(new Error(`Client request "${method}" timed out`));
        }
      }, 1000);
      pendingClientReqs.set(id, {
        resolve: resolveReq,
        reject: rejectReq,
        timer,
      });
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })}\n`
      );
    });
  };

  const server = new GuardrailMcpServer({ ...opts, requestClient });

  const rl = createInterface({
    input: process.stdin,
    terminal: false,
  });

  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      const errRes: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      };
      process.stdout.write(`${JSON.stringify(errRes)}\n`);
      return;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      const errRes: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request" },
      };
      process.stdout.write(`${JSON.stringify(errRes)}\n`);
      return;
    }

    const msg = parsed as Record<string, unknown>;

    try {
      // Handle responses to server-initiated requests (e.g. roots/list)
      if (
        typeof msg.method !== "string" &&
        typeof msg.id === "string" &&
        pendingClientReqs.has(msg.id)
      ) {
        const waiter = pendingClientReqs.get(msg.id)!;
        clearTimeout(waiter.timer);
        pendingClientReqs.delete(msg.id);
        if (msg.error) {
          waiter.reject(new Error(String((msg.error as { message?: string }).message ?? "Client error")));
        } else {
          waiter.resolve(msg.result);
        }
        return;
      }

      const res = await server.handleRequest(msg as unknown as JsonRpcRequest);
      if (res) {
        process.stdout.write(`${JSON.stringify(res)}\n`);
      }
    } catch (err) {
      const errRes: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : null,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : "Internal server error",
        },
      };
      process.stdout.write(`${JSON.stringify(errRes)}\n`);
    }
  });

  const cleanup = () => {
    for (const [, waiter] of pendingClientReqs) {
      clearTimeout(waiter.timer);
    }
    pendingClientReqs.clear();
    server.close();
    process.exit(0);
  };

  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
}

startStdioServer();
