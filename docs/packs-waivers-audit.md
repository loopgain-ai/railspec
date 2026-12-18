# Policy Packs, Signed Waivers & Audit Logs

RailSpec scales from a single developer's `intent.yaml` to organization-wide engineering guardrails using three composable primitives: **Policy Packs**, **Ed25519 Signed Waivers**, and **Client-Side Redacted Audit Logs**.

---

## Shared Policy Packs (`kind: pack` & `extends:`)

Define reusable baseline guardrails and domain glossary bindings in a `kind: pack` file:

```yaml
version: "0.2"
kind: "pack"
id: "@acme/prod-safety"
description: "Baseline production safety guardrails for all Acme services."
invariants:
  - id: "no-force-push"
    rule: "command !invokes 'git push --force'"
    tools: ["shell"]
    baseline: true
    on_violation: "block_call"
  - id: "no-env-write"
    rule: "path !endsWith '.env'"
    tools: ["file_write"]
    baseline: true
    on_violation: "halt_and_alert"
```

Include local or registry packs in any repo's `intent.yaml` via `extends:`:

```yaml
version: "0.2"
id: "billing-service"
extends:
  - "./packs/security.intent.yaml"
  - "@acme/prod-safety@^1.0.0"
```

### Deterministic Resolution & `intent.lock.yaml`

* **Commands:**
  ```bash
  npx railspec use @acme/prod-safety@^1.0.0   # Add pack to extends: & lock digest
  npx railspec sync                           # Sync & verify SHA-256 digests in intent.lock.yaml
  npx railspec resolve --format yaml          # Inspect the merged effective IntentGraph
  npx railspec publish ./pack.intent.yaml --version 1.0.0
  ```
* **Safety guarantees:** `src/ir/resolver.ts` enforces max inheritance depth (5), max `extends` count (20), cycle detection, path-traversal protection, diamond version conflict detection, and offline SHA-256 integrity checks against `intent.lock.yaml`.
* **Audited `overrides[]`:** To replace or disable an inherited baseline rule, repos must declare an explicit `overrides[]` entry with a namespaced target (`<pack-id>::<rule-id>`) and a mandatory non-empty `reason`. Baseline overrides are surfaced prominently in `railspec drift` and PR reviews.
  ```yaml
  overrides:
    - target: "@acme/prod-safety::no-env-write"
      action: "replace"
      reason: "Local fixture generator writes to test/.env.example only (SEC-412)."
  ```

---

## Human Approvals & Ed25519 Signed Waivers

When an invariant sets `on_violation: "require_approval"`, you can attach an `approval` policy block:

```yaml
invariants:
  - id: "prod-migration"
    when: "env == 'prod'"
    rule: "command !invokes 'prisma migrate deploy'"
    tools: ["shell"]
    on_violation: "require_approval"
    approval:
      route: "infra-oncall"
      allow_self_approval: false
      max_waiver_ttl: "2h"
      offline_fallback: "fail_closed"
```

* **Scoped Ed25519 waiver tokens:** Approvers issue cryptographically signed waiver tokens (`SignedWaiverTokenSchema`) scoped either:
  * **`once`** — Pinned to the exact tool payload SHA-256 hash (`payload_hash`), valid for a single matching execution.
  * **`timeboxed`** — Valid for the specified `invariant_id`, `repo`, and `actor` until `expires_at` (capped at 4 hours).
* **Controls:** `allow_self_approval: false` enforces separation of duties (`actor !== approver`). `offline_fallback` controls behavior when offline (`fail_closed` vs. `local_ask`).
* **Local management:**
  ```bash
  npx railspec waiver list
  npx railspec waiver revoke <waiver-id>
  ```

---

## Redacted Audit Logs (`railspec audit`)

Every guardrail decision is redacted **client-side** (`src/runtime/redact.ts`) to strip secrets (Bearer tokens, API keys, passwords, private keys) before writing to a bounded local JSONL spool at `~/.railspec/audit-spool.jsonl`.

```bash
# Tail recent local guardrail decisions
npx railspec audit tail --limit 20

# Preview redacted payload before syncing
npx railspec audit preview

# Flush redacted events to an optional team endpoint
npx railspec audit flush --endpoint https://audit.example.com/ingest
```

Secrets never leave your machine — raw payloads are redacted prior to disk persistence and prior to any optional `audit flush`.
