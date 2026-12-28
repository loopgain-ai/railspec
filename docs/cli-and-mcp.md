# CLI, MCP Server & Agent Integrations

Requires **Node.js ≥ 20**. Install globally or invoke directly via `npx railspec` (package: [`railspec`](https://www.npmjs.com/package/railspec)).

## CLI Command Reference

### Core Spec & Compilation Commands

| Command | Description |
| --- | --- |
| `railspec init [--template trial-expiry-notifier\|refund-approval] [--out intent.yaml]` | Scaffold a starter `intent.yaml` in the current repository. |
| `railspec validate [--spec intent.yaml] [--all]` | Zod-validate `intent.yaml` (or all discovered specs under root + `specs/`). |
| `railspec compile [--spec intent.yaml] [--format yaml\|md\|vitest\|pytest] [--out <file>]` | Compile `intent.yaml` into clean YAML, Agent Markdown (`.spec.md`), Vitest (`.test.ts`), or pytest (`test_*.py`). |
| `railspec status [--spec intent.yaml] [--json]` | Show current workspace spec status, lockfile/pack state, and auth configuration. |
| `railspec studio [--spec intent.yaml] [--port <port>] [--no-open]` | Launch a localhost-only (`127.0.0.1`), token-authenticated RailSpec Studio live-synced with `intent.yaml`. |

### Guardrail, Drift & Verification Commands

| Command | Description |
| --- | --- |
| `railspec guard [--spec intent.yaml] --tool <name> [--payload '<json>']` | Deterministically evaluate a single tool call against `invariants[]` (non-zero exit on violation). |
| `railspec hook [--spec intent.yaml] [--format auto\|antigravity\|claude\|raw] [--mode off\|shadow\|enforce]` | `PreToolUse` stdin/stdout guardrail hook for AI coding agents. |
| `railspec drift [--spec intent.yaml] [--all] [--base <git-ref\|file>] [--strict] [--tests <file>] [--schema <file>] [--fix] [--report [file]]` | Run Tier 1 deterministic drift detection across bindings, schemas, tests, and PR invariant diffs. |
| `railspec diff-gate [--spec intent.yaml] [--base <git-ref>] [--tests <file>] [--json]` | Inspect unified diffs to reject test tampering (`.skip()`, `@ts-ignore`, `# type: ignore`, entrypoint mocking, weakened invariants). |
| `railspec verify [--spec intent.yaml] [--scope full_suite\|file_slice] [--tests <file>] [--build-cmd <cmd>] [--test-cmd <cmd>] [--no-checkpoint] [--json]` | Run end-to-end verification (build, tests, `diff-gate`, drift) with optional git shadow checkpoints. |
| `railspec rollback --ref <refs/railspec/snapshots/...> [--spec intent.yaml] [--json]` | Restore the workspace to a previously recorded shadow checkpoint. |

### Packs, Registry, Auth, Waivers & Audit Commands

| Command | Description |
| --- | --- |
| `railspec resolve [--spec intent.yaml] [--format json\|yaml]` | Resolve all `extends:` packs and `overrides[]` into the merged effective `IntentGraph`. |
| `railspec use <pack-or-path> [--spec intent.yaml] [--vendor]` | Add a local or registry pack to `extends:` and update `intent.lock.yaml`. |
| `railspec sync [--spec intent.yaml] [--vendor] [--registry https://...]` | Sync registry packs into the local cache / vendored directory and lock SHA-256 digests. |
| `railspec publish <pack.intent.yaml> --version <semver> [--registry https://...]` | Publish a `kind: pack` specification to a RailSpec pack registry. |
| `railspec login [--endpoint https://...] [--no-browser]` / `railspec logout` | Authenticate via device login for team registries/audit sync, or clear stored credentials. |
| `railspec waiver <list\|revoke <waiver-id>>` | List active Ed25519 approval waivers or revoke a waiver locally. |
| `railspec audit <tail\|preview\|flush> [--limit 20] [--endpoint https://...]` | Inspect redacted local guardrail decisions (`~/.railspec/audit-spool.jsonl`) or flush to a team endpoint. |

### MCP & Agent Setup Commands

| Command | Description |
| --- | --- |
| `railspec mcp [--spec intent.yaml] [--root <dir>] [--enforce-only] [-- <upstream-mcp-cmd> ...]` | Start the `railspec-mcp` stdio server, or wrap an upstream MCP server as a transparent guardrail proxy. |
| `railspec setup <antigravity\|claude\|claude-desktop\|codex\|cursor\|grok> [--install <dir>] [--published] [--force]` | Install RailSpec MCP configuration, rules, and skills for your AI coding agent. Native `PreToolUse` hooks are installed for Claude Code and Antigravity. Codex and Cursor receive MCP + skill/rules and rely on the upstream MCP proxy and CI `railspec diff-gate`. |

---

## MCP Server (`railspec-mcp`) — 13 Tools

Published on the Official MCP Registry as `io.github.loopgain-ai/railspec`. When running inside an AI coding agent, the host agent supplies the LLM directly — **no external `LLM_API_KEY` is required**.

| Tool | Phase / Purpose |
| --- | --- |
| `intent_open_studio` | Open the embedded MCP App RailSpec Studio (side pane) and push highlighted Phase 1 `issues[]`, Phase 2 `counterexamples[]`, Phase 3 `suggestedInvariants[]`, or Phase 5 audit results. |
| `intent_list_specs` | List root `intent.yaml` and `specs/*.intent.yaml` files in a workspace (`workspaceRoot`). |
| `intent_read` | Read and validate an `intent.yaml` file (plus resolved pack metadata). |
| `intent_write` | Persist a full validated `IntentGraph` to `specPath`. |
| `intent_apply_binding` | Persist a Phase 1 typed binding (`phrase`, `start`, `end`, `type`, `schema_ref`, `definition`). |
| `intent_lock_assertion` | Persist a Phase 2 edge-case assertion (`id`, `scenario`, `input`, `expected`). |
| `intent_add_invariant` | Persist a Phase 3 deterministic guardrail (`id`, `rule`, `when`, `tools`, `on_violation`). |
| `intent_compile` | Compile `intent.yaml` to `yaml`, `md`, `vitest`, or `pytest` directly from MCP. |
| `intent_check_drift` | Run Tier 1 deterministic drift detection + return the Tier 2 semantic review checklist. |
| `guardrail_evaluate_tool_call` | Dry-run or enforce `invariants[]` against a `{ tool, payload }` call. |
| `guardrail_list_invariants` | Return active invariants (including inherited pack rules). |
| `guardrail_reload_spec` | Reload `intent.yaml` from disk after out-of-band edits. |
| `guardrail_get_audit_log` | Retrieve recent redacted guardrail decisions from the session audit buffer. |

### Transparent Upstream MCP Proxy

Wrap any existing stdio MCP server to enforce `intent.yaml` invariants on every upstream `tools/call` before it executes:

```bash
npx railspec mcp --spec ./intent.yaml -- npx -y @modelcontextprotocol/server-postgres "$DATABASE_URL"
```

Pass `--enforce-only` if you want the proxy to expose only the upstream tools (hiding RailSpec's authoring tools while still enforcing `invariants[]`).

---

## Agent Setup Quick Reference

```bash
# Antigravity (embedded MCP App Studio + PreToolUse hook + rules & skill)
npx railspec setup antigravity --install ~/.gemini/config/plugins/railspec

# Claude Code (per-project hook + MCP + skill)
npx railspec setup claude --install /path/to/your/repo

# Claude Desktop (global claude_desktop_config.json + native MCP App panel)
npx railspec setup claude-desktop --install

# OpenAI Codex (MCP server + skill; no native PreToolUse file hook)
npx railspec setup codex --install /path/to/your/repo

# Grok Build / Cursor (MCP server + rules; no native PreToolUse file hook)
npx railspec setup grok --install /path/to/your/repo
npx railspec setup cursor --install /path/to/your/repo
```

Codex and Cursor do not expose native `PreToolUse` file hooks. After setup, enforce `intent.yaml` invariants through the RailSpec MCP server, wrap other MCP servers with `npx railspec mcp --spec ./intent.yaml -- <upstream-mcp-cmd>`, and run `npx railspec diff-gate` in CI. Claude Code and Antigravity additionally install a local `PreToolUse` hook via `railspec setup claude` / `railspec setup antigravity`.
