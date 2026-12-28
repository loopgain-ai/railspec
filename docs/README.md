# RailSpec Documentation

Welcome to the complete technical documentation for **RailSpec** — Executable Intent Studio & deterministic MCP guardrails backed by one diffable, Zod-validated `intent.yaml` Intermediate Representation (IR v0.1 / v0.2).

You can also browse this documentation interactively on the web at **[railspec.dev/docs](https://railspec.dev/docs)** or try the Studio without installing anything at **[railspec.dev/studio](https://railspec.dev/studio)**.

## Documentation Guides

| Guide | What It Covers |
| --- | --- |
| **[`intent.yaml` Schema Reference](intent-yaml.md)** | Complete IR v0.1 / v0.2 specification: `intent`, `bindings[]`, `assertions[]`, `invariants[]`, `entrypoint`, `layout`, repo-level vs. per-feature specs, and annotated examples. |
| **[Deterministic Guardrails](guardrails.md)** | Guardrail DSL (`<field> <op> <value>`), all 16 operators, token-aware shell rules (`!invokes`), conditional `when` clauses, portable `tools` groups (`shell`, `file_write`, `file_read`), `on_violation` actions, native `PreToolUse` hooks on Claude Code and Antigravity, and MCP / proxy / CI `diff-gate` enforcement on Codex and Cursor. |
| **[CLI, MCP Server & Agent Integrations](cli-and-mcp.md)** | Every `railspec` CLI command and flag, all 13 `railspec-mcp` tools, upstream MCP proxy mode, local Studio server, and setup for Antigravity, Claude Code, Claude Desktop, OpenAI Codex, Grok Build, and Cursor. |
| **[Drift, Test Compilation & `diff-gate`](drift-and-verification.md)** | Compiling `intent.yaml` to Vitest / pytest / Markdown, Tier 1 & Tier 2 drift detection (`--base`, `--all`, `--fix`, `--report`), anti-tampering `diff-gate`, and `verify` / `rollback` shadow checkpoints. |
| **[Policy Packs, Signed Waivers & Audit Logs](packs-waivers-audit.md)** | Reusable `kind: pack` baselines via `extends:` and `intent.lock.yaml`, audited `overrides[]`, Ed25519-signed approval waivers (`once` / `timeboxed`), and client-side redacted audit spools. |

## The 5-Phase RailSpec Workflow

RailSpec is built around five modular phases over a single shared IR (`intent.yaml`). Each phase works standalone via CLI/MCP/hooks or together in RailSpec Studio:

1. **Phase 1 — Typed NL Linter (`intent` + `bindings[]`):** Highlight ambiguous words in plain English (*"active users"*, *"almost over"*) and bind them to real workspace schemas (`db.users.last_login_at`, `src/billing.ts#isEligible`, tool names).
2. **Phase 2 — Counterexample Engine (`assertions[]`):** Resolve concrete edge cases before implementation and lock them into deterministic `input` → `expected` assertions.
3. **Phase 3 — Deterministic Guardrail Runtime (`invariants[]`):** Enforce hard rules in pure TypeScript (no `eval`, no LLM in the loop) via native `PreToolUse` hooks on Claude Code and Antigravity, or via the MCP server, transparent upstream MCP proxy, and CI `railspec diff-gate` on Codex and Cursor.
4. **Phase 4 — Bidirectional Spatial Canvas (`layout.nodes[]`):** Inspect and edit the full contract graph visually, with live drift highlights and Plain-English Review Mode for non-engineering stakeholders.
5. **Phase 5 — Compilers, `diff-gate` & Continuous Drift (`railspec compile|drift|diff-gate`):** Export runnable Vitest/pytest suites with `@railspec-generated` provenance hashes, reject test-tampering diffs, and catch spec-to-code drift in CI.
