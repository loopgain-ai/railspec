# `intent.yaml` Schema Reference (IR v0.1 / v0.2)

`intent.yaml` is RailSpec's single, diffable, Zod-validated Intermediate Representation (`src/ir/schema.ts`). Every RailSpec tool — the Studio, CLI, MCP server, compilers, guardrail engine, and drift checker — reads and writes this exact format.

## Top-Level Fields

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `version` | `"0.1" \| "0.2"` | Yes | IR schema version. Use `"0.1"` for standard specs or `"0.2"` when using packs, `extends`, or `approval` configs. |
| `kind` | `"spec" \| "pack"` | No | Defaults to `"spec"`. Set to `"pack"` for reusable baseline guardrail/glossary packs included via `extends:`. |
| `id` | `string` | Yes | For specs: alphanumeric start, `[a-zA-Z0-9_-]`, max 64 chars (e.g., `trial-expiry-notifier`). For packs: supports scoped IDs like `@org/prod-safety`. |
| `description` | `string` | No | Optional human-readable summary (max 1,000 chars). |
| `extends` | `string[]` | No | Up to 20 local paths (`./packs/security.intent.yaml`) or registry pack refs (`@org/prod-safety@^1.0.0`). |
| `intent` | `object` | Required for `spec` | Contains `raw`, optional `schema_context`, and optional `entrypoint`. |
| `bindings` | `Binding[]` | Default `[]` | Phase 1 typed mappings from phrases in `intent.raw` to workspace schemas/code (max 200). |
| `assertions` | `Assertion[]` | Default `[]` | Phase 2 locked edge cases compiled into Vitest or pytest suites (max 200). |
| `invariants` | `Invariant[]` | Default `[]` | Phase 3 deterministic runtime guardrails evaluated on tool calls (max 200). |
| `overrides` | `Override[]` | No | Audited `replace` or `disable` entries for inherited pack invariants (max 100). |
| `layout` | `{ nodes: LayoutNode[] }` | No | Phase 4 Spatial Canvas node coordinates (`id`, `x`, `y`, max 500). |

---

## `intent` Block

```yaml
intent:
  raw: "Notify active users when their trial is almost over."
  schema_context: |
    CREATE TABLE users (
      id UUID PRIMARY KEY,
      status TEXT,
      last_login_at TIMESTAMP,
      trial_ends_at TIMESTAMP
    );
  entrypoint:
    module: "./src/notifier"
    function: "evaluateTrialNotification"
```

* **`raw`** (`string`, max 8,000 chars): Plain-English description of the feature or workflow. Phase 1 `bindings[]` anchor directly to character offsets in this string.
* **`schema_context`** (`string`, max 32,000 chars, optional): Relevant SQL DDL, Prisma schema, TypeScript interfaces, or Pydantic models. Included in compiled `.spec.md` output and checked by Tier 1 drift detection.
* **`entrypoint`** (optional): Enables zero-edit imports in compiled Vitest (`.test.ts`) and pytest (`test_*.py`) suites.
  * `module`: Safe relative path or package specifier (no `..` or leading `/`, max 200 chars).
  * `function`: Valid identifier matching `/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/`.

---

## `bindings[]` — Phase 1 Typed NL Bindings

Each binding resolves an ambiguous phrase in `intent.raw` to a concrete schema reference and definition:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | Unique binding ID (e.g., `bind-1`, max 64 chars). |
| `phrase` | `string` | Yes | Exact substring from `intent.raw` (max 500 chars). |
| `start` | `number` | Required for `spec` | 0-based start character offset in `intent.raw`. |
| `end` | `number` | Required for `spec` | Exclusive end character offset in `intent.raw`. |
| `type` | enum | Yes | `"query_filter" \| "threshold" \| "action" \| "entity" \| "custom"`. |
| `schema_ref` | `string` | No | Database column (`db.users.last_login_at`), code symbol (`src/users.ts#isActiveUser`), or tool name (`email.send_template`). |
| `definition` | `string` | Yes | Exact predicate, formula, or behavioral definition (max 2,000 chars). |
| `from` | `string` | No | Optional provenance reference when inherited from a glossary pack. |

> **Tip:** When `schema_ref` uses `path/to/file.ts#SymbolName` (or `.py`, `.sql`, `.prisma`, `.go`, `.rs`, etc.), `railspec drift` reads the file on disk and verifies that both the file and symbol still exist.

---

## `assertions[]` — Phase 2 Edge-Case Assertions

Each assertion locks a concrete scenario before implementation and compiles directly into a Vitest or pytest test case:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | Unique assertion ID (e.g., `edge-01`, max 64 chars). |
| `scenario` | `string` | Yes | Human-readable description of the edge case (max 500 chars). |
| `binding_id` | `string` | No | Optional link to the `bindings[].id` this edge case exercises. |
| `input` | `Record<string, unknown>` | Yes | Structured input payload passed to the implementation. |
| `expected` | `Record<string, unknown>` | Yes | Expected output object matched in generated tests. |

```yaml
assertions:
  - id: "edge-01"
    scenario: "User already upgraded to a paid plan"
    binding_id: "bind-2"
    input:
      status: "active_paid"
      last_login_at: "-2h"
      trial_ends_at: "+24h"
    expected:
      action: "skip"
      reason: "already_paid"
```

---

## `invariants[]` — Phase 3 Deterministic Guardrails

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | Unique invariant ID (e.g., `inv-01`, max 64 chars). |
| `when` | `string` | No | Optional precondition `<field> <op> <value>`. Rule only applies when `when` evaluates true. |
| `rule` | `string` | Yes | Deterministic expression `<field> <op> <value>` (see [Deterministic Guardrails](guardrails.md)). |
| `on_violation` | enum | Yes | `"block_call" \| "require_approval" \| "halt_and_alert"`. |
| `required` | `boolean` | No | If `true`, missing payload fields fail closed instead of skipping the rule. |
| `baseline` | `boolean` | No | Marks an invariant as a baseline policy rule (flagged in drift/PR checks if overridden). |
| `tools` | `string[]` | No | Restricts evaluation to specific tool names or canonical tool groups (`shell`, `file_write`, `file_read`). |
| `approval` | `ApprovalConfig` | No | Optional approval workflow config for `require_approval` (`route`, `allow_self_approval`, `max_waiver_ttl`, `offline_fallback`). |

---

## Repo-Level vs. Per-Feature Specs

RailSpec supports two complementary layouts in the same repository:

1. **Root `intent.yaml` (repo-level):** Holds ongoing safety guardrails (blocking destructive shell commands, `.env` edits, force pushes) and shared domain bindings. Claude Code and Antigravity `PreToolUse` hooks auto-load the root `intent.yaml` on every agent tool call. Codex and Cursor load the same root spec through MCP, the upstream MCP proxy, and CI `railspec diff-gate`.
2. **Per-feature `specs/<feature>.intent.yaml`:** Scopes a single feature's intent, bindings, `entrypoint`, and `assertions[]` so every spec stays compact and auditable. `railspec drift --all` and `railspec validate --all` automatically discover both root `intent.yaml` and all `specs/**/*.yaml` files.

---

## Complete Annotated Example

```yaml
version: "0.2"
id: "trial-expiry-notifier"
description: "Send deduped trial expiry reminders to active trial users."
intent:
  raw: "Notify active users when their trial is almost over."
  schema_context: |
    CREATE TABLE users (
      id UUID PRIMARY KEY,
      status TEXT,
      last_login_at TIMESTAMP,
      trial_ends_at TIMESTAMP
    );
  entrypoint:
    module: "./src/trial-notifier"
    function: "evaluateTrialNotification"
bindings:
  - id: "bind-1"
    phrase: "Notify"
    start: 0
    end: 6
    type: "action"
    schema_ref: "email.send_template"
    definition: "template='trial_ending_v2', dedupe_key=user_id+':trial_48h'"
  - id: "bind-2"
    phrase: "active users"
    start: 7
    end: 19
    type: "query_filter"
    schema_ref: "db.users.last_login_at"
    definition: "last_login_at >= NOW() - INTERVAL '7 days' AND status = 'trial'"
  - id: "bind-3"
    phrase: "almost over"
    start: 40
    end: 51
    type: "threshold"
    schema_ref: "db.users.trial_ends_at"
    definition: "trial_ends_at BETWEEN NOW() AND NOW() + INTERVAL '48 hours'"
assertions:
  - id: "edge-01"
    scenario: "User already upgraded to a paid plan"
    binding_id: "bind-2"
    input: { status: "active_paid", last_login_at: "-2h", trial_ends_at: "+24h" }
    expected: { action: "skip", reason: "already_paid" }
  - id: "edge-02"
    scenario: "Trial already expired 2 hours ago"
    binding_id: "bind-3"
    input: { status: "trial", last_login_at: "-1h", trial_ends_at: "-2h" }
    expected: { action: "skip", reason: "already_expired" }
invariants:
  - id: "inv-01"
    rule: "batch_size <= 500"
    tools: ["email.send_template"]
    required: true
    on_violation: "halt_and_alert"
  - id: "inv-02"
    rule: "command !invokes 'git push --force'"
    tools: ["shell"]
    on_violation: "block_call"
  - id: "inv-03"
    when: "env == 'prod'"
    rule: "amount_cents <= 25000"
    on_violation: "require_approval"
    approval:
      route: "finance-review"
      allow_self_approval: false
      max_waiver_ttl: "2h"
      offline_fallback: "fail_closed"
```
