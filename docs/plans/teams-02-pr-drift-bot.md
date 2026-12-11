# Feature 2: GitHub / GitLab PR Drift Bot

> **Tier:** Teams (with single-repo `railspec drift --base main` diff engine free in OSS)  
> **Status:** Design Ready for Review  
> **Master Plan:** [paid-features-plan.md](paid-features-plan.md)

---

## 1. Proof of Value: Why This Feature Earns Its Place

### The Concrete Pain (What Single-Snapshot Drift Misses)
Today's `railspec drift` ([src/engine/drift.ts](../../src/engine/drift.ts)) only inspects a **single snapshot** of `intent.yaml`. That misses the #1 real-world failure mode on teams using AI coding agents:

1. **Stealth Guardrail Weakening:** An AI agent (or rushed developer) hits a guardrail (`batch_size <= 500` or `command !invokes 'git push --force'`), edits `intent.yaml` to raise the limit to `50000` or deletes the rule so its task passes, and opens a PR. Single-snapshot `railspec drift` reports **`CLEAN (0 errors, 0 warnings)`**.
2. **Dropped Edge Cases:** A PR deletes a failing `assertion` from `intent.yaml` instead of fixing the code bug. Again, single-snapshot drift says `CLEAN`.
3. **Silent Schema Breakage Across Repos:** Repo A renames `users.last_login_at` → `users.last_seen_at` in `schema.prisma`. Repo A passes all its own tests, while Repo B's `intent.yaml` silently drifts out of date.
4. **CI Setup Friction:** Asking every repo in a 15-repo org to wire up custom GitHub Actions YAML, cache keys, and PR comment scripts means 12 of the 15 repos never set it up.

### Why Teams Will Pay
* **2-click GitHub/GitLab App install** — zero CI YAML boilerplate across all org repos.
* **Catches contract regressions (`base` vs. `head`)**, not just static syntax errors.
* **Cross-repo blast-radius detection** using the org's indexed `schema_ref` graph.
* **Built for 30-second PR reviews** — silent on clean PRs, one self-updating plain-English comment when something actually matters, and one-click `/railspec fix` for mechanical drift.

---

## 2. Target Audience & Simplicity Principles

| Audience | What They Care About (in 30 seconds) | Design Rule |
| :--- | :--- | :--- |
| **PR Reviewer** (Tech Lead / Security) | *"Did this PR weaken any guardrails, drop edge cases, or break contracts?"* | Traffic-light summary in plain English. Group by **Guardrail Changes**, **Broken Contracts**, **Cross-Repo Impact**—never dump raw internal node IDs or jargon. |
| **PR Author** (Human or AI Agent) | *"How do I fix this in 10 seconds?"* | One-click `/railspec fix` comment command for mechanical drift + copyable CLI/agent fix snippet. |
| **Engineering Team** | *"Don't spam our PRs."* | **Silent when clean** (green Commit Check only, zero PR comment). When findings exist, maintain **one sticky comment** updated in place on new commits. |

---

## 3. Redesigning Existing `drift.ts` (OSS Upgrade + Bot Engine)

To make Feature 2 genuinely great, we should upgrade `src/engine/drift.ts` with a **Contract Diff Engine** (`diffIntentGraphs(base, head)`)—available in OSS via `railspec drift --base main` and executed automatically by the PR Bot:

### Regression Rules Detected (`base` vs. `head`)

| Category | What Is Detected | Default Severity |
| :--- | :--- | :--- |
| **Guardrail Removed** | An invariant present in `base` was deleted in `head` | **Error** (blocks merge unless acknowledged) |
| **Guardrail Weakened** | `on_violation` downgraded (`block_call` → `require_approval`), numeric bound loosened (`<= 500` → `<= 5000`), `when:` added to narrow an unconditional rule, or `tools[]` narrowed | **Error** (blocks merge unless acknowledged) |
| **Baseline Pack Overridden** | New `overrides[]` entry targeting a `baseline: true` invariant from Feature 1's Registry | **Warning / Reviewer Ack** (shows author's `reason`) |
| **Edge Case Removed** | Locked `assertions[]` entry deleted in `head` | **Warning** |
| **Broken `schema_ref`** | Code/schema file modified in this PR removed a symbol referenced by `bindings[].schema_ref` | **Error** |
| **Uncovered Assertion** | New/existing `assertions[]` ID missing from compiled test file | **Error** |
| **Outdated Org Pack** | `intent.lock.yaml` pins an older version of an org pack that has a newer baseline release | **Info** (non-blocking nudge) |
| **Cross-Repo Impact** *(Cloud)* | A schema/type symbol changed in this PR is referenced by `schema_ref` in another repo's `intent.yaml` | **Warning** (links directly to affected repos/specs) |

### Deterministic Weakening Detection (No LLM Needed)
For numeric rules (`<=`, `<`, `>=`, `>`), comparing `base` vs. `head` is pure math:
* `x <= 500` → `x <= 1000` ⇒ **weakened**
* `x <= 500` → `x <= 250` ⇒ **tightened** (highlighted green as a positive safety improvement!)
* `on_violation` strictness order: `block_call` > `halt_and_alert` > `require_approval`. Moving right ⇒ **weakened**.
* Any structural change to an invariant's `rule` that isn't provably tighter is flagged neutrally as **modified (review required)** so reviewers always see it without false certainty.

---

## 4. PR Experience (What Users Actually See)

### Case A: Clean PR (90% of PRs)
* **GitHub Check Run / GitLab Pipeline Status:** `RailSpec Contract Check — Passed (3 specs checked, 0 drift)`
* **PR Comment:** **None.** Zero noise.

### Case B: PR With Regressions or Drift (Sticky Self-Updating Comment)

```markdown
<!-- railspec-drift-bot -->
### 🛡️ RailSpec Contract Check — Action Needed

**1 guardrail weakened · 1 broken schema ref · 1 cross-repo impact**

#### 1. Guardrail Changes (Review Required)
| Spec | Rule | Change |
| :--- | :--- | :--- |
| `intent.yaml` | `batch_size <= 500` → `batch_size <= 5000` | 🔴 **Weakened** (limit raised 10×) |
| `intent.yaml` | `@acme/prod-safety::no-force-push` | 🟡 **Override added** — *"Temporary migration script"* |

#### 2. Broken Contracts
* **`specs/trial-notifier.intent.yaml`:** Binding `"active users"` points to `prisma/schema.prisma#User.last_login_at`, which was renamed/removed in this PR.

#### 3. Cross-Repo Impact
* Renaming `User.last_login_at` also affects **`acme/notifications`** (`intent.yaml`, binding `"active users"`).

---
**Quick actions:**
* Comment `/railspec fix` to auto-commit mechanical fixes (offsets, layout, test stubs).
* Reviewers: comment `/railspec ack` to approve intentional guardrail changes, or approve via GitHub review.
* [Inspect visually in RailSpec Studio ↗](https://railspec.dev/studio/...)
```

*(Note how the final link naturally bridges into Feature 5's Hosted Studio without requiring it!)*

---

## 5. Architecture & Data Flow

```mermaid
flowchart LR
  GH[GitHub / GitLab Webhook\npull_request opened/sync] --> API[RailSpec Cloud Webhook Handler]
  API --> Q[Async Job Queue]
  Q --> WORKER[Stateless Drift Worker]
  WORKER -->|Fetch changed files + intent.yaml + intent.lock.yaml| GH
  WORKER -->|Fetch cached org packs| REG[Feature 1 Registry]
  WORKER -->|Run OSS diffIntentGraphs + detectGraphDrift| ENGINE[Deterministic Drift Engine]
  WORKER -->|Lookup affected schema_refs| IDX[(Org Schema Index)]
  WORKER -->|Update Check Run + Sticky Comment| GH
  WORKER -->|Record repo pack versions| ADOPT[(Fleet Adoption Matrix)]
```

### Key Architectural Decisions
1. **Zero Full-Repo Clones Needed for 95% of PRs:**
   * Using the GitHub/GitLab Trees + Contents API, the worker fetches only `intent.yaml` files, `intent.lock.yaml`, referenced `schema_ref` files, and the PR's changed file list.
   * **Result:** Check completes in **2–5 seconds** (faster than CI even boots a runner) and never executes untrusted repo code!
2. **Populates Feature 1's Adoption Matrix for Free:**
   * Every time the PR Bot inspects `main` or a PR's `intent.lock.yaml`, it updates the org's **Fleet Adoption Matrix** automatically—no extra CI step needed.
3. **Cross-Repo Schema Index:**
   * On every push to `main`, the worker indexes each repo's `bindings[].schema_ref` (e.g., `db.users.last_login_at`, `User.last_login_at`) in Postgres.
   * When any PR modifies a `.sql`, `.prisma`, `.graphql`, `.proto`, or schema `.ts`/`.py` file, the worker diffs removed/renamed identifiers against the Org Schema Index to surface cross-repo blast radius instantly.
4. **Minimal Permissions & Security:**
   * Default GitHub App permissions: `contents: read`, `pull_requests: write`, `checks: write`.
   * Write access (`contents: write`) is **only** requested if the team opts into the `/railspec fix` auto-commit command.
   * All webhook payloads verified with HMAC-SHA256; zero source code persisted at rest (only parsed `schema_ref` tokens and drift metadata).

---

## 6. Configuration UX (Zero-Config Defaults + Cloud UI)

* **Out of the box:** Install the GitHub/GitLab App → choose "All repos" or specific repos → active immediately.
* **Team Settings UI (RailSpec Cloud):** Simple toggle switches (no YAML memorization):
  * Merge gate mode: **Advisory (Warn only)** vs. **Smart Block (Default)** vs. **Strict (Block all warnings)**.
  * Require explicit `/railspec ack` from a Team Admin / Codeowner when a `baseline: true` invariant is overridden or weakened.
  * Enable/disable cross-repo impact alerts and outdated pack nudges.
  * Optional `.railspec.yml` in a repo for teams that prefer per-repo config-as-code.

---

## 7. Implementation Checklist (When Ready to Build)

1. **OSS Core (`src/engine/drift.ts` & `cli/intent-cli.ts`):**
   * Add `diffIntentGraphs(base, head)` with deterministic weakening/tightening/removal detection.
   * Add `railspec drift --base <git-ref>` CLI flag so developers get the same regression checks locally.
   * Improve `formatDriftReportMarkdown()` to use the cleaner, audience-friendly grouping.
2. **Cloud PR Bot Service:**
   * GitHub App + GitLab webhook receiver, stateless drift worker (API-based file fetching, no code execution), sticky comment manager, `/railspec fix` and `/railspec ack` command handler.
   * Org Schema Index (updated on `main` pushes) + Fleet Adoption Matrix sync.
   * Simple Teams Settings UI for merge-gate policy.
