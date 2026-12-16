---
name: railspec
description: >-
  Turn vague feature requests or agent workflows into a typed, verifiable
  intent.yaml specification before writing code or taking real actions: bind
  ambiguous phrases to workspace schemas (Phase 1), resolve concrete edge-case
  counterexamples into assertions and Vitest tests (Phase 2), enforce
  deterministic runtime guardrails (Phase 3), inspect/edit on the Spatial Canvas
  (Phase 4), and verify zero contract drift after implementation (Phase 5).
---

# RailSpec Workflow (`intent.yaml` · IR v0.1)

Use this workflow whenever a user gives an ambiguous feature spec, asks to
harden an agent workflow with guardrails, or works with an `intent.yaml` file.

> **No external `LLM_API_KEY` required:** Inside AI coding agents (Antigravity,
> Claude Code, Codex, Cursor), *you* (the host agent) perform Phase 1 ambiguity
> analysis, Phase 2 edge-case probing, and Tier 2 semantic drift reviews using
> real workspace files, then persist structured results via RailSpec's MCP tools.

## The 5-Step Contract Loop

### Phase 1 — Typed Natural Language (Eliminate Ambiguity)
1. Inspect the workspace for existing schemas (SQL migrations, Prisma models,
   TypeScript interfaces, OpenAPI specs, or `intent.yaml`).
2. Read the active spec via MCP tool `intent_read` (or create one with
   `railspec init` / `intent_write`).
3. Exhaustively identify **every** vague adjective, metric, threshold,
   ambiguous entity/scope, or unspecified action in `intent.raw` (do not cap at
   3–5—return as many as are genuinely ambiguous, e.g., *"active users"*,
   *"almost over"*, *"notify"*, *"large refunds"*, *"immediately"*), with 2–3
   plain-English suggestions grounded in actual workspace schema fields
   (marking the single best/safest option with `recommended: true` and an
   optional brief `rationale` so it appears at the top with `(Recommended)`).
   Self-check the entire `intent.raw` text before presenting so no ambiguous
   wording is left unbound.
4. **In MCP App hosts (Antigravity, Claude Desktop, Codex Desktop, Grok Build/Cursor, VS Code):**
   Immediately call
   `intent_open_studio(phase: "p1", specPath: ..., issues: [...])` to open
   RailSpec Studio with the ambiguous phrases highlighted and clickable
   suggestion cards ready—do **not** use chat Q&A popups when Studio is
   available. Guide the user through clicking/binding in Studio (edits auto-save
   to `intent.yaml`), or apply bindings via `intent_apply_binding` if they reply
   in chat.
   **In terminal-only hosts (Claude Code CLI / Codex):** You can still push
   visual cards via `intent_open_studio` (users running `railspec studio` get a
   live-synced side-by-side browser/Simple Browser Studio), or confirm each
   binding in chat and lock it with `intent_apply_binding`.

### Phase 2 — Counterexample Loops (Lock Edge Cases & Tests)
1. From the bound intent, existing `assertions[]`, and workspace schemas/code,
   generate a **comprehensive, non-redundant** set of tricky edge-case scenarios
   (as many as are genuinely needed rather than stopping at a fixed count—cover
   **every** binding with at least 1–2 scenarios plus cross-binding
   interactions). Systematically sweep relevant failure modes:
   boundary/off-by-one values, null/empty/malformed inputs,
   retries/idempotency/duplicates, concurrency/stale state,
   timezone/currency/unit mismatches, permission/role bypasses, and
   partial/upstream failures. Give each case concrete JSON `input` payloads, a
   `binding_id`, a plain-English `question`, and 2–3 mutually exclusive
   `options` (marking the best option with `recommended: true` and a short
   `rationale`), and self-check for uncovered bindings or failure modes before
   presenting them.
2. **In MCP App hosts (Antigravity, Claude Desktop, Codex Desktop, Grok Build/Cursor, VS Code):**
   Push them directly into Studio via
   `intent_open_studio(phase: "p2", counterexamples: [...])` so the user
   clicks each outcome visually (auto-saving into `assertions[]`).
   **In terminal-only hosts (Claude Code CLI / Codex):** Push via
   `intent_open_studio` for live `railspec studio` companion sync, or present
   them as numbered choices in chat and lock every decision via
   `intent_lock_assertion`.
3. Compile runnable tests with `intent_compile(format: "vitest", outPath: ...)`
   for JS/TS repos or `intent_compile(format: "pytest", outPath: ...)` for
   Python repos (or `railspec compile --format vitest|pytest`) before
   implementing production code.

### Phase 3 — Deterministic Runtime Guardrails (Enforce Hard Boundaries)
1. Systematically sweep every risky or side-effecting surface in the spec and
   codebase (do not cap at 3–5): destructive shell commands, protected/sensitive
   file paths and secrets, destructive DB/API/external calls, spend/batch/rate
   caps, environment-gated (`when:`) rules, and approval gates. Skip rules
   already covered by active `invariants[]` and self-check that no
   side-effecting tool or spec boundary is left unguarded.
2. **In MCP App hosts (Antigravity, Claude Desktop, Codex Desktop, Grok Build/Cursor, VS Code):**
   Push tailored guardrail suggestions directly into Studio via
   `intent_open_studio(phase: "p3", suggestedInvariants: [...])` (with plain-English
   `label`, `rule`, `on_violation`, optional canonical `tools` scope like
   `["file_write"]` or `["shell"]`—normalized across Antigravity, Claude Code,
   Codex, and Cursor so read-only calls aren't blocked—`rationale`,
   `recommended`, and optional `test_tool`/`test_payload`) so the user can click
   to add and test them visually.
   **In terminal-only hosts:** Add deterministic rules via `intent_add_invariant`,
   using supported operators (`<=`, `>=`, `<`, `>`, `==`, `!=`, `contains`,
   `!contains`, `startsWith`, `!startsWith`, `endsWith`, `!endsWith`, `invokes`,
   `!invokes`, `matches`, `!matches`):
   - `batch_size <= 500` (`halt_and_alert`)
   - `amount_cents <= 25000` (`require_approval`)
   - `tool != 'db.drop_table'` (`block_call`)
   - `command !invokes 'rm -rf'` (`block_call` — token-aware; won't block `grep 'rm -rf'`)
   - `command !invokes 'git commit --no-verify'` (`block_call`, `tools: ["shell"]`)
   - `path !endsWith '.env'` (`require_approval`, `tools: ["file_write"]`)
3. Before executing risky tool calls, verify them via
   `guardrail_evaluate_tool_call` (or rely on the active `PreToolUse` hook /
   transparent MCP upstream proxy).

### Phase 4 — Visual Inspection & Editing (Spatial Canvas / Studio)
- In MCP App hosts (Antigravity, Claude Desktop, Codex Desktop, Grok Build/Cursor, VS Code), call
  `intent_open_studio` to open the live interactive **RailSpec Studio** directly
  in the side pane or inline chat (with **Expand** for fullscreen).
- In terminal-only hosts (Claude Code CLI / Codex), run `railspec studio` to
  open the live-synced **RailSpec Studio** side-by-side in your browser or IDE
  Simple Browser, or edit `intent.yaml` via the MCP tools.

### Phase 5 — Final Verification & Drift Gate
Before declaring a task complete (or when auditing an existing repo):
1. Run `intent_check_drift` (or `railspec drift --spec intent.yaml --tests ...`)
   for deterministic Tier 1 checks (binding offsets, `schema_ref` coverage,
   invariant syntax, guardrail scoping/safety warnings, compiled test coverage,
   and orphaned canvas nodes).
2. Run a fresh-eyes Tier 2 final audit comparing `intent.yaml`, docs, hooks,
   compiled specs/tests, and live source files to catch renamed fields,
   payload-key mismatches, skipped branches, or unimplemented constraints.
3. Confirm `intent.yaml` validation, drift checks, and locked assertions are
   enforced by automated tests—and run the project's test suite to verify
   everything passes.
4. **In MCP App hosts (Antigravity, Claude Desktop, Codex Desktop, Grok Build/Cursor, VS Code) or
   when `railspec studio` is running:** Push the structured verification result
   into Phase 5 via `intent_open_studio(phase: "p5", finalAudit: { status, timestamp, summary, testsPassed, testsFailed, reportPath, gates: [...] })`
   so the completed audit and test count are clearly displayed in Studio.
5. Whenever saving a Markdown drift report to disk, write it under the
   gitignored `.railspec/reports/` directory (e.g., via `railspec drift --report`
   or `intent_check_drift(writeReport: true)`) rather than the repository root.
