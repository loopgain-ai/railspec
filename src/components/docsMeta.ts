import { type StudioPhase } from "../mcp/useMcpAppBridge";

export type DocSectionId =
  | "overview"
  | "getting-started"
  | "intent-yaml"
  | "guardrails"
  | "cli"
  | "mcp-and-agents"
  | "drift-and-diff-gate"
  | "packs-waivers-audit";

export const VALID_DOC_SECTIONS = new Set<DocSectionId>([
  "overview",
  "getting-started",
  "intent-yaml",
  "guardrails",
  "cli",
  "mcp-and-agents",
  "drift-and-diff-gate",
  "packs-waivers-audit",
]);

export interface DocSectionMeta {
  id: DocSectionId;
  group: "Start Here" | "Core Reference" | "Verification & Teams";
  title: string;
  shortTitle: string;
  summary: string;
  keywords: string;
  studioPhase?: StudioPhase;
}

export const DOC_SECTIONS: DocSectionMeta[] = [
  {
    id: "overview",
    group: "Start Here",
    title: "Overview & 5-Phase Architecture",
    shortTitle: "Overview",
    summary:
      "How RailSpec turns plain-English intent and AGENTS.md rules into typed bindings, compiled tests, deterministic guardrails, and continuous CI drift verification.",
    keywords:
      "architecture phases workflow repo feature intent.yaml agents.md why railspec",
    studioPhase: "p1",
  },
  {
    id: "getting-started",
    group: "Start Here",
    title: "Getting Started & Agent Setup",
    shortTitle: "Getting Started",
    summary:
      "Install RailSpec in under a minute across Antigravity, Claude Code, Claude Desktop, OpenAI Codex, Grok Build, Cursor, or standalone CLI.",
    keywords:
      "install setup antigravity claude desktop codex cursor grok npx studio local",
  },
  {
    id: "intent-yaml",
    group: "Core Reference",
    title: "intent.yaml Schema Reference",
    shortTitle: "intent.yaml Schema",
    summary:
      "Complete IR v0.1 / v0.2 specification covering top-level fields, intent.entrypoint, bindings[], assertions[], invariants[], and layout.nodes[].",
    keywords:
      "schema ir version kind id extends intent raw schema_context entrypoint bindings assertions invariants overrides layout zod",
    studioPhase: "p1",
  },
  {
    id: "guardrails",
    group: "Core Reference",
    title: "Deterministic Guardrails",
    shortTitle: "Guardrails DSL",
    summary:
      "Pure TypeScript rule engine with 16 operators, token-aware !invokes shell parsing, conditional when clauses, portable tool groups, and fail-closed enforcement.",
    keywords:
      "guardrail invariant rule operator invokes contains startsWith endsWith matches when required tools shell file_write file_read on_violation block_call require_approval halt_and_alert",
    studioPhase: "p3",
  },
  {
    id: "cli",
    group: "Core Reference",
    title: "CLI Command Reference",
    shortTitle: "CLI Reference",
    summary:
      "Every railspec CLI command and flag for authoring, compiling, guarding, verifying, managing policy packs, waivers, and audit logs.",
    keywords:
      "cli command init validate compile drift diff-gate verify rollback guard hook mcp studio setup resolve use sync publish waiver audit login logout status",
  },
  {
    id: "mcp-and-agents",
    group: "Core Reference",
    title: "MCP Server & Upstream Proxy",
    shortTitle: "MCP & Proxy",
    summary:
      "All 13 railspec-mcp tools, embedded MCP App Studio side pane, Official MCP Registry publishing, and wrapping any stdio MCP server as a guardrail proxy.",
    keywords:
      "mcp railspec-mcp proxy enforce-only intent_open_studio intent_read intent_write intent_apply_binding intent_lock_assertion intent_add_invariant intent_compile intent_check_drift guardrail_evaluate_tool_call",
  },
  {
    id: "drift-and-diff-gate",
    group: "Verification & Teams",
    title: "Compilation, Drift & diff-gate",
    shortTitle: "Drift & diff-gate",
    summary:
      "Compile Vitest/pytest suites with @railspec-generated SHA-256 provenance headers, detect Tier 1 & Tier 2 drift, block test tampering, and use shadow checkpoints.",
    keywords:
      "compile vitest pytest markdown drift tier1 tier2 diff-gate skip ts-ignore tampering verify rollback checkpoint ci github actions",
    studioPhase: "p5",
  },
  {
    id: "packs-waivers-audit",
    group: "Verification & Teams",
    title: "Policy Packs, Signed Waivers & Audit Logs",
    shortTitle: "Packs, Waivers & Audit",
    summary:
      "Share baseline guardrails across repos with kind: pack and intent.lock.yaml, enforce Ed25519 approval waivers, and inspect client-side redacted audit spools.",
    keywords:
      "pack extends lockfile intent.lock.yaml overrides baseline waiver ed25519 once timeboxed allow_self_approval offline_fallback audit spool redact",
  },
];
