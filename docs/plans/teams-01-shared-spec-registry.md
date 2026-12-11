# Feature 1: Shared Spec & Guardrail Registry (`extends`)

> **Tier:** Teams (with local relative-path `extends` free in OSS)  
> **Status:** Design Ready for Review  
> **Master Plan:** [paid-features-plan.md](paid-features-plan.md)

---

## 1. Proof of Value: Why This Feature Earns Its Place

### The Concrete Pain (Multi-Repo Drift & Copy-Paste Tax)
RailSpec v0.1 eliminates ambiguity and unsafe agent actions **inside a single repo**. The moment an engineering team has 5–20 repos (`api`, `billing`, `worker`, `infra`, `web`, etc.) all using AI coding agents, two new failure modes appear:

1. **Guardrail Fragmentation:** Security adds `command !invokes 'terraform destroy'` and `command !invokes 'git push --force'` to `api/intent.yaml`. The other 7 repos never get it. An agent in `infra` runs a destructive command because nobody opened 7 copy-paste PRs.
2. **Cross-Repo Semantic Drift:** `"active users"` is bound to `last_login_at >= 7d` in `billing/intent.yaml`, `last_login_at >= 30d` in `notifications/intent.yaml`, and `status = 'active'` in `analytics/intent.yaml`. Ambiguity returns at the organization layer.

### Why Teams Will Pay (Instead of Git Submodules or Copy-Paste)
* **Git submodules** break agent hooks, confuse developers, and don't provide versioned rollouts or visibility.
* **Copy-paste** gives zero auditability—engineering leads cannot answer *"Which of our 14 repos have the new prod-DB guardrail?"*
* **A Typed, Lockfile-Backed Registry** turns org standards into a 1-line dependency (`extends: ["@acme/prod-safety@^1.2.0"]`) with:
  * **Zero hot-path latency** (`PreToolUse` hooks evaluate purely from local lockfile + cache in `<5ms`, offline-safe).
  * **Canonical domain bindings** that automatically feed Phase 1 linting across every repo.
  * **Fleet visibility** (know exactly which repos are behind on critical guardrails).

### The Open-Core Wedge
* **Free (OSS):** `extends` supports **local relative paths** (`./shared/base.intent.yaml`) inside a single repo/monorepo. Devs learn the primitive for free.
* **Paid (Teams):** `extends` supports **private org registry packs** (`@acme/prod-safety@^1.2.0`) with semver publishing, team access control, integrity-verified lockfiles, and an adoption matrix dashboard.

---

## 2. IR Changes (`intent.yaml` · Additive v0.2)

### Key Design Insight from Current Codebase
In `src/ir/schema.ts`, `BindingSchema` currently requires `start` and `end` character offsets into `intent.raw`, and `src/engine/drift.ts` flags errors if `raw.slice(b.start, b.end) !== b.phrase`.  
A shared org pack (like `@acme/domain-glossary` or `@acme/git-safety`) has **no single `intent.raw` paragraph**—it exports reusable `bindings[]` and `invariants[]`.

Therefore, IR v0.2 introduces **`kind: "spec" | "pack"`** (defaulting to `"spec"` for 100% backward compatibility with v0.1 files).

### A. Reusable Org Pack (`kind: "pack"`)

```yaml
version: "0.2"
kind: "pack"
id: "@acme/prod-safety"
description: "Baseline shell, git, and database guardrails for Acme repos."
bindings:
  - id: "active-users"
    phrase: "active users"
    type: "query_filter"
    schema_ref: "db.users.last_login_at"
    definition: "last_login_at >= NOW() - INTERVAL '7 days' AND status = 'trial'"
invariants:
  - id: "no-force-push"
    rule: "command !invokes 'git push --force'"
    on_violation: "block_call"
    tools: ["shell"]
    baseline: true # Signals this is an org baseline; overrides require explicit justification
  - id: "max-email-batch"
    rule: "batch_size <= 500"
    on_violation: "require_approval"
    tools: ["email.send_template"]
    baseline: true
```

* When `kind === "pack"`, `intent.raw` is optional and `BindingSchema.start` / `end` are optional.
* When `kind === "spec"` (default), `intent.raw` and `start`/`end` remain required as in v0.1.

### B. Consuming a Pack in a Repo/Feature Spec

```yaml
version: "0.2"
id: "trial-expiry-notifier"
extends:
  - "@acme/prod-safety@^1.2.0"
  - "@acme/domain-glossary@^2.0.0"
  - "./shared/local-overrides.intent.yaml"
intent:
  raw: "Notify active users when their trial is almost over."
bindings:
  - id: "bind-1"
    phrase: "active users"
    start: 7
    end: 19
    from: "@acme/domain-glossary::active-users" # Inherits type, schema_ref, definition
invariants:
  - id: "inv-local-01"
    rule: "batch_size <= 250" # Tightens @acme/prod-safety::max-email-batch
    on_violation: "halt_and_alert"
    tools: ["email.send_template"]
overrides:
  - target: "@acme/prod-safety::max-email-batch"
    action: "replace" # or "disable"
    reason: "Notification service uses stricter local cap (250) in inv-local-01"
```

---

## 3. Deterministic Merge & Resolution Semantics

To keep Phase 3 `GuardrailEngine` 100% predictable and free of subtle precedence bugs:

1. **Resolution Order:** Depth-first, left-to-right across `extends[]`, followed by the local `intent.yaml` last.
   * **Cycle detection:** Fail immediately with a clear path (`A -> B -> A`).
   * **Max depth:** `5` (prevents sprawling inheritance trees).
   * **Diamond dependencies:** If both `@acme/a` and `@acme/b` extend `@acme/base`, resolve `@acme/base` once if semver ranges are compatible; otherwise fail `railspec sync` with a conflict error.
2. **Namespaced IDs (No Accidental Collisions):**
   * Every inherited item is internally qualified as `<pack-id>::<item-id>` (e.g., `@acme/prod-safety::no-force-push`).
   * Two different packs both using `inv-01` will **never** silently overwrite each other.
3. **Invariants Merge:**
   * All inherited invariants are active alongside local invariants (logical AND: a tool call must satisfy *every* applicable invariant).
   * To weaken or disable an inherited invariant, the child **must** add an explicit `overrides[]` entry referencing `<pack-id>::<inv-id>` with a non-empty `reason`.
   * **Governance hook:** If the target invariant has `baseline: true`, `railspec drift` emits a **warning** (and Feature 2's PR Drift Bot highlights it prominently in PR review). *(In the future Enterprise tier, `locked: true` will make overrides a hard error.)*
4. **Bindings Merge (Glossary vs. Local Offsets):**
   * Inherited pack bindings are exposed on the resolved graph as `glossary[]` (never injected directly into `bindings[]` without offsets, so `intent.raw` offsets never break).
   * A local binding with `from: "@acme/domain-glossary::active-users"` automatically inherits `type`, `schema_ref`, and `definition`.
   * **Cross-Repo Drift Detection:** If a local binding defines the same `phrase` as an inherited glossary entry *without* `from` and with a different `definition`, `railspec drift` warns: *"Local definition of 'active users' diverges from @acme/domain-glossary::active-users."*
5. **Assertions Merge:**
   * Packs may optionally export baseline `assertions[]` (e.g., security test vectors). They are namespaced and compiled into the repo's Vitest/pytest output alongside local assertions.

---

## 4. Lockfile & Offline-First Architecture (`intent.lock.yaml`)

### Why This Is Non-Negotiable
`railspec hook` (`PreToolUse`) executes on **every tool call** an AI agent makes. Making a network round-trip on the hot path would:
* Add 100–500ms latency to every agent action,
* Break developers working offline or on flaky Wi-Fi,
* Create a single point of failure for local coding.

### Two-Phase Split: Sync (Network) vs. Evaluate (Pure Local)

```mermaid
flowchart LR
  subgraph Sync["1. Sync Time (railspec sync / CI)"]
    CLI[railspec sync] -->|HTTPS + Token| REG[RailSpec Registry API]
    REG -->|Signed Pack + SHA-256| LOCK[intent.lock.yaml]
    REG --> CACHE["Local Cache\n~/.railspec/cache/<sha256>.yaml"]
  end

  subgraph Eval["2. Hot Path (railspec hook / guard / mcp)"]
    HOOK[PreToolUse / MCP] -->|Read Only, <5ms| SPEC[intent.yaml + intent.lock.yaml]
    SPEC --> CACHE
    CACHE --> ENGINE[Pure TS GuardrailEngine]
  end
```

### `intent.lock.yaml` Structure (Committed to Git)

```yaml
lockfileVersion: 1
resolvedAt: "2026-12-10T18:30:00Z"
packages:
  "@acme/prod-safety@^1.2.0":
    id: "@acme/prod-safety"
    version: "1.2.4"
    integrity: "sha256-9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
    registry: "https://registry.railspec.dev"
    dependencies: []
```

### Failure Semantics (Explicit & Safe)
* **Integrity mismatch** (cached file hash != `intent.lock.yaml` `integrity`): **Fail closed** immediately with an error.
* **Missing cache entry** (fresh git clone before `railspec sync`):
  * `railspec guard` / `railspec hook` **fails closed** with an actionable message: `Missing cached pack @acme/prod-safety@1.2.4. Run 'npx railspec sync'.`
  * Optional `railspec sync --vendor` writes immutable pack snapshots into `.railspec/vendor/` for air-gapped CI or zero-network environments.
* **Registry unreachable during `railspec sync`:** Keeps existing `intent.lock.yaml` + cache intact; never clobbers working state.

---

## 5. CLI, MCP & Cloud UX

### CLI Commands
| Command | Purpose |
| :--- | :--- |
| `railspec use <pack>` | **Primary dev command (1-step):** Adds `@acme/prod-safety` to `extends[]`, resolves semver, updates `intent.lock.yaml`, and populates local cache (like `npm install`). |
| `railspec publish <file> --version <semver>` | Validates pack schema (`kind: "pack"`), computes SHA-256, publishes immutable version to org registry. |
| `railspec sync [--vendor]` | Re-syncs `extends[]` on fresh clone or CI, updates `intent.lock.yaml`, populates local cache (and optional `.railspec/vendor/`). |
| `railspec outdated` | Lists inherited packs with newer available versions and summarizes added/changed invariants. |
| `railspec resolve --spec ./intent.yaml` | Outputs the fully merged, flattened `IntentGraph` (with provenance annotations) for debugging or CI inspection. |

### MCP & Studio Integration
* `intent_read` returns both the raw local `IntentGraph` and a `resolved` summary (inherited invariants, glossary bindings, active overrides).
* In **RailSpec Studio** (local & MCP App):
  * Phase 1 linter auto-suggests matching inherited `glossary[]` bindings first (badged with `@acme/domain-glossary`).
  * Phase 3 Guardrail panel displays inherited invariants with a pack badge (`@acme/prod-safety@1.2.4`) and read-only lock indicator (with a one-click *"Override with reason"* action).
  * Phase 4 Spatial Canvas groups inherited nodes under a subtle pack container so teams can see local vs. org rules at a glance.

### RailSpec Cloud (Teams Web UI)
1. **Pack Catalog:** Browse org packs, version history, and visual diffs between versions (`v1.2.3 -> v1.2.4`).
2. **Fleet Adoption Matrix:** Table showing every connected repo, which pack versions are pinned in its `intent.lock.yaml`, which repos are outdated, and which repos have active `overrides[]` on `baseline: true` invariants.

---

## 6. Registry API Surface (Minimal & Stateless)

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/v1/orgs/:org/packs` | `GET` | List packs in org (with latest version & metadata). |
| `/v1/orgs/:org/packs/:name/versions` | `POST` | Publish an immutable semver version (validates Zod schema server-side, stores canonical YAML + SHA-256). |
| `/v1/orgs/:org/packs/:name/resolve?range=^1.2.0` | `GET` | Resolve semver range to exact version + integrity hash + download URL. |
| `/v1/orgs/:org/packs/:name/versions/:ver` | `GET` | Fetch immutable pack YAML (`Cache-Control: public, max-age=31536000, immutable` for authenticated CDN/edge caching). |
| `/v1/orgs/:org/adoption` | `GET` | Fleet adoption matrix (populated by Feature 2 PR Bot / CI check-ins). |

**Auth:** Bearer token (short-lived user token from `railspec login`, or scoped read-only CI token `RAILSPEC_TOKEN` for GitHub Actions / GitLab CI).

---

## 7. Implementation Checklist (When Ready to Build)

1. **OSS Core (`src/ir/` & `src/engine/`):**
   * Extend `src/ir/schema.ts` with `version: "0.2"`, `kind: "spec" | "pack"`, `extends[]`, `overrides[]`, `Binding.from`, `Invariant.baseline`.
   * Implement `src/ir/resolver.ts` (cycle detection, depth limit, namespaced merge, relative-path resolution).
   * Update `src/engine/drift.ts` to check glossary divergence and `baseline: true` overrides.
2. **CLI (`cli/intent-cli.ts`):**
   * Add `sync`, `publish`, `outdated`, `resolve`, and `intent.lock.yaml` parser/writer + SHA-256 verification.
3. **Cloud Registry Service:**
   * Pack storage (immutable YAML blobs + Postgres metadata), semver resolver API, Teams Web UI (Catalog + Adoption Matrix).
