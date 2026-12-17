# RailSpec (`intent.yaml` · IR v0.1)

This repository uses **RailSpec** (Executable Intent Studio & deterministic MCP
guardrails) to keep specifications unambiguous, edge-case tested,
guardrail-enforced, and drift-verified across AI coding agents (Antigravity,
Claude Code, OpenAI Codex, and Cursor).

## Working with `intent.yaml`
- **No external API key needed in coding agents:** When running inside
  Antigravity, Claude Code, Codex, or Cursor, the host agent performs Phase 1
  ambiguity linting, Phase 2 edge-case probing, and Tier 2 semantic drift checks
  directly against workspace schemas and persists results via MCP tools.
- **Read / edit / verify the IR** via the `railspec` MCP tools (`intent_read`,
  `intent_write`, `intent_apply_binding`, `intent_lock_assertion`,
  `intent_add_invariant`, `intent_compile`, `intent_check_drift`,
  `intent_open_studio`, `guardrail_evaluate_tool_call`,
  `guardrail_list_invariants`, `guardrail_reload_spec`,
  `guardrail_get_audit_log`) or the `railspec` CLI (`npm run railspec --
  validate|compile|drift|guard|hook`).
- **Pre-flight & post-flight contract loop:** Follow the `railspec` skill: bind
  ambiguous terms first, resolve all required concrete edge cases covering every
  binding and failure mode into `assertions[]`, compile runnable tests, enforce
  hard `invariants[]` across all risky surfaces, and run
  `intent_check_drift` / `railspec drift` before finishing.
- **Hard guardrails:** Never bypass `invariants[]` in `intent.yaml`. All tool
  calls evaluated by `GuardrailEngine` or `PreToolUse` hooks (`railspec hook`)
  must satisfy the declared boundaries.

## Releases & Subscriber Updates
- **Version sync across every release (`vX.Y.Z`):** Always bump the version together in:
  - `package.json` & `package-lock.json`
  - `server.json` (both top-level `version` and `packages[0].version`, keeping `description` <= 100 chars)
  - `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, and `integrations/claude-code/.claude-plugin/plugin.json`
  - `.cursor-plugin/plugin.json`
  - `mcp/guardrail-server.ts` (`SERVER_INFO.version`)
- **Automated publish & local sync:**
  - Push to `main`, tag `vX.Y.Z`, and run `gh workflow run release.yml --ref main` (publishes `railspec@X.Y.Z` to npm with provenance **and** updates `io.github.loopgain-ai/railspec` on the Official MCP Registry via GitHub OIDC).
  - If `integrations/claude-code/skills/railspec/SKILL.md` changed, keep it synced with `.agents/skills/railspec/SKILL.md`.
  - Run `npm run sync:antigravity` to refresh the local Antigravity plugin bundle.
- **Subscriber broadcast:** Whenever cutting a new RailSpec release (`vX.Y.Z`) or shipping a notable update, **always ask the user** whether it should be sent as an update email to the `RailSpec` Resend segment.
- Never send a subscriber broadcast automatically without explicit user approval.
- Use the shared RailSpec email template in `server/subscribe-email.ts` (`buildReleaseUpdateEmail`) and `scripts/send-release-email.mjs` (`--preview`, `--test <email>`, `--draft`, or `--send`) so every update email matches the `railspec.dev` design and sends from `RailSpec <updates@railspec.dev>`.
