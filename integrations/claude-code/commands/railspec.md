---
description: Run the 5-step RailSpec workflow (bind ambiguities, probe edge cases, compile tests, attach guardrails, verify zero drift)
argument-hint: "[optional plain-English intent or path to intent.yaml]"
---

Run the **RailSpec** 5-step contract workflow for `$ARGUMENTS` (no external
`LLM_API_KEY` needed — use workspace files directly):

1. Read the workspace schemas and call `intent_read(specPath: "<workspace>/intent.yaml")` (or create `intent.yaml` with `intent_write` if none exists).
2. Exhaustively identify every ambiguous phrase in `intent.raw` (do not cap at 3–5; cover every vague term, undefined threshold, ambiguous entity/scope, and unspecified action, and self-check the full intent before presenting), ask the user to confirm concrete schema-grounded definitions (`file#symbol` or `table.column`), and persist them with `intent_apply_binding`.
3. Propose a comprehensive, non-redundant set of concrete edge-case counterexamples with mutually exclusive choices (do not cap at 3–5; cover every binding plus boundary, null/empty, retry/idempotency, state/race, unit/timezone, permission, and upstream-failure modes), ask the user via `AskUserQuestion`, lock each answer with `intent_lock_assertion`, and compile runnable tests with `intent_compile(format: "vitest")` (JS/TS) or `intent_compile(format: "pytest")` (Python).
4. Systematically sweep every risky or side-effecting surface to propose hard runtime `invariants[]` (destructive shell commands, protected paths/secrets, DB/API mutations, spend/batch/rate limits, `when:` prod gates—preferring token-aware `command !invokes '...'` with `tools: ["shell"]` and `path !endsWith '...'` with `tools: ["file_write"]` to avoid false positives on reads/grep) and lock them via `intent_add_invariant`.
5. After implementing until generated tests pass, call `intent_check_drift(specPath, testPath)` and verify there is zero structural or semantic drift between `intent.yaml`, tests, and live workspace files. If saving a written drift report, put it in `.railspec/reports/` (e.g. `intent_check_drift(writeReport: true)` or `railspec drift --report`, which auto-creates `.railspec/.gitignore`).
