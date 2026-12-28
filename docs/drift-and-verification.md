# Drift Verification, Test Compilation & `diff-gate`

RailSpec keeps your specification, tests, and implementation locked together from initial authoring through CI/CD.

## Compiling `intent.yaml`

From a single `intent.yaml`, `railspec compile` produces four artifacts:

```bash
npx railspec compile --spec ./intent.yaml --format yaml
npx railspec compile --spec ./intent.yaml --format md --out ./specs/trial.spec.md
npx railspec compile --spec ./intent.yaml --format vitest --out ./tests/trial.test.ts
npx railspec compile --spec ./intent.yaml --format pytest --out ./tests/test_trial.py
```

* **Vitest (`.test.ts`) & pytest (`test_*.py`):** Every locked Phase 2 `assertions[]` entry becomes a runnable test case. When `intent.entrypoint` (`module` + `function`) is set, RailSpec generates zero-edit imports automatically.
* **Provenance Header (`@railspec-generated`):** Compiled test files embed a deterministic SHA-256 hash of `assertions[]` in their header. Native `PreToolUse` hooks on Claude Code, Antigravity, Codex CLI, and Cursor block direct agent edits to generated test files, forcing changes to go through `intent.yaml` and `railspec compile`. `railspec diff-gate` remains the CI check that rejects those edits at merge time.
* **Agent Markdown (`.spec.md`):** Generates a clean, unambiguous specification document including `schema_context`, typed bindings, edge-case table, and runtime invariants.

---

## Contract Drift Verification (`railspec drift`)

RailSpec runs a two-tier drift engine (`src/engine/drift.ts`):

### Tier 1 — Deterministic Structural Checks (Zero LLM, CI-Safe)
* **Binding offset drift:** Detects stale `start`/`end` character offsets when `intent.raw` is edited, plus overlapping or duplicate phrase bindings. Auto-fixable with `--fix`.
* **Schema & code symbol drift:** Verifies `schema_ref` tokens against `schema_context` / `--schema <file>`, and when `schema_ref` uses `path/to/file.ts#SymbolName`, reads the file on disk to confirm both the file and exported symbol still exist.
* **Test coverage drift:** Reads compiled test files (`--tests <file>`) and verifies every locked `assertions[].id` is present and not missing.
* **Invariant syntax & PR weakening drift:** Flags unparseable `rule` or `when` expressions. With `--base main`, diffs the current `intent.yaml` against the base branch and flags removed invariants, loosened numeric thresholds, or downgraded `on_violation` actions (e.g., `halt_and_alert` → `block_call`).
* **Pack & override drift:** Flags glossary definition divergences, baseline overrides, and dangling `overrides[]` whose target `<pack>::<rule>` no longer exists.

### Tier 2 — Semantic Review Checklist
When invoked inside an AI coding agent via `intent_check_drift` (or written to a Markdown report via `--report`), RailSpec pairs Tier 1 findings with a structured Tier 2 checklist so the agent verifies whether actual implementation logic still satisfies every binding definition and edge case.

### Recommended CI Step

```bash
# Validate every spec in the repo
npx railspec validate --all

# Check structural + PR weakening drift across root intent.yaml and specs/
npx railspec drift --all --base origin/main --strict

# Reject test tampering or weakened contracts in the PR diff
npx railspec diff-gate --base origin/main
```

---

## Anti-Tampering `diff-gate`

AI coding agents occasionally try to "make tests pass" by skipping assertions, silencing type errors, mocking out the function under test, or weakening guardrails in `intent.yaml`.

`railspec diff-gate` (`src/runtime/diff-gate.ts`) deterministically parses the unified git diff (plus untracked files) and rejects:
* Direct edits, deletions, or header stripping on `@railspec-generated` test files
* Newly introduced test skips (`.skip(`, `xit(`, `xdescribe(`, `pytest.mark.skip`, `unittest.skip`)
* Type/lint suppression escape hatches (`@ts-ignore`, `@ts-expect-error`, `# type: ignore`)
* Entrypoint mocking in tests targeting `intent.entrypoint.function`
* Weakened `invariants[]` or dropped `assertions[]` relative to `--base`

---

## `railspec verify` & Shadow Checkpoints (`rollback`)

`railspec verify` orchestrates build, test execution, `diff-gate`, and `drift` in one reproducible verification step. By default it captures a lightweight git shadow checkpoint (`refs/railspec/snapshots/...`) so if an agent run introduces regressions or tampering, you can cleanly restore the workspace:

```bash
npx railspec verify --spec ./intent.yaml --build-cmd "npm run build" --test-cmd "npm test"
npx railspec rollback --ref refs/railspec/snapshots/<id>
```
