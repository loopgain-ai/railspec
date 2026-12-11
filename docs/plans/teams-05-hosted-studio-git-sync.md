# Feature 5: Hosted Studio w/ Two-Way Git Sync & PR Review

> **Tier:** Teams (local/offline browser Studio & MCP App remain free in OSS; **Stakeholder Reviewers** included free on Teams)  
> **Status:** Design Ready for Review  
> **Master Plan:** [paid-features-plan.md](paid-features-plan.md)

---

## 1. Proof of Value: Why This Feature Earns Its Place

### The Concrete Pain (Specs Die When Non-Devs Can't Touch Them)
Today, `railspec.dev/studio` ([src/App.tsx](../../src/App.tsx)) is an isolated `localStorage` sandbox with manual file download/upload. That leaves two big gaps for teams:

1. **PMs, Finance, and Security Won't Review YAML in GitHub:** The whole point of RailSpec is resolving business ambiguity (*"what counts as an active user?"*, *"what if a user already upgraded?"*, *"over what dollar amount should Finance approve?"*). Today, engineers still end up guessing because non-devs won't install an IDE or read character-offset YAML diffs.
2. **Standalone Web Studio Needs Self-Hosted `LLM_API_KEY`:** Outside an AI coding agent, live ambiguity linting and counterexample generation require users to deploy their own `/api/llm` proxy ([server/llm-proxy.ts](../../server/llm-proxy.ts)).

### Why Teams Will Pay
* **1-Click PR Review Links (embedded right in Feature 2's PR Bot comment):** PMs and Security click a link, inspect the spec in plain English, click to resolve edge cases, and hit **"Save to PR"**—zero Git, zero YAML, zero IDE.
* **Git Remains the Single Source of Truth:** Two-way sync reads from and commits directly back to GitHub/GitLab branches—never a separate siloed wiki that drifts from code.
* **Managed LLM Included (or Org BYOK):** Zero-config ambiguity linting, counterexample generation, and ticket-to-spec drafting right in the browser.
* **Free Stakeholder Reviewers:** PMs, Legal, and Finance can review and approve specs in Review Mode without burning paid developer seats—removing the #1 friction to org-wide adoption.

---

## 2. Target Audience & Simplicity Principles (Studio UX Redesign)

Today's `src/App.tsx` displays all 5 technical phases, raw YAML/Vitest tabs, and SQL/TypeScript schema blocks simultaneously. That's great for engineers, but overwhelming for a PM or Finance lead.

Hosted Studio introduces a **two-mode UI** (auto-selected by entry point & role, switchable in 1 click):

| Mode | Audience | What They See |
| :--- | :--- | :--- |
| **Review Mode** *(Default for PR links & non-devs)* | PM, Finance, Legal, Security, Eng Manager | **Plain-English Spec Card** (no raw YAML or character offsets visible by default):<br>1. **Definitions:** Inline highlighted phrases with plain-English tooltips.<br>2. **Edge-Case Decisions:** Interactive Q&A cards where reviewers can click options or leave a comment.<br>3. **Safety Guardrails:** Plain-English rule badges with red/green PR diff highlights.<br>**Top actions:** `Approve Spec` (submits GitHub/GitLab PR approval) or `Commit Changes to PR`. |
| **Builder Mode** *(Full Studio)* | Engineers & Spec Authors | Existing 5-phase Studio + **Repo / Branch / Spec Switcher**, **Org Glossary autocomplete** (Feature 1), **Visual PR Diff Overlay** on the Spatial Canvas, and YAML / Markdown / Vitest / pytest preview. |

---

## 3. Core Workflows

### Workflow A: PR Spec Review (Engineer → PM / Security → Merged PR)
1. Engineer (or AI agent) opens a PR adding or modifying `specs/refund-policy.intent.yaml`.
2. Feature 2's PR Drift Bot comment includes: **[Review visually in RailSpec Studio ↗]**.
3. PM / Finance lead opens the link in **Review Mode** (signed in via GitHub/Google/Slack SSO as a free Stakeholder Reviewer).
4. PM sees 2 unresolved edge cases and a guardrail change (`$250` cap). They click the desired edge-case options and click **`Commit Changes to PR`** (or **`Approve Spec`**).
5. RailSpec Cloud auto-reconciles offsets (`reconcileStructuralDrift`), commits the clean `intent.yaml` diff to the PR branch, and updates the PR check.

### Workflow B: Brief / Ticket → Draft Spec PR (PM or Eng → AI Agent)
1. PM or Tech Lead opens Hosted Studio, selects repo `acme/billing`, and clicks **`New Feature Spec`**.
2. Pastes a product brief (or Linear / Jira issue text).
3. Managed LLM (grounded in the repo's indexed `schema_context` and Feature 1's `@org/domain-glossary`) highlights ambiguities and generates 3–5 edge-case counterexamples.
4. User resolves them visually in 2 minutes and clicks **`Open PR`** → creates branch `railspec/<feature-id>` with `specs/<feature-id>.intent.yaml` ready for Claude Code / Cursor / Antigravity to implement!

---

## 4. Two-Way Git Sync Architecture (Git = Source of Truth)

```mermaid
flowchart LR
  UI["Hosted Studio\n(Review Mode / Builder Mode)"] --> API["RailSpec Cloud Studio API"]
  API -->|Read intent.yaml + baseSha + schemas| GH["GitHub / GitLab API\n(reuses Feature 2 App)"]
  API -->|Load org glossary & packs| REG["Feature 1 Registry"]
  API -->|Lint & Counterexamples| LLM["Managed LLM Proxy\n(or Org BYOK)"]
  UI -->|Save to PR / Open PR| API
  API -->|Zod validate + reconcileStructuralDrift\n+ commit with baseSha| GH
```

### Reliability & Conflict Safety
1. **No Database Drift:** Hosted Studio never stores a competing "master copy" of `intent.yaml`. Draft edits live in short-lived browser/session state until committed to Git.
2. **Optimistic Concurrency (`baseSha`):** Every load captures the Git blob SHA. Commits pass `baseSha` to the GitHub/GitLab API. If a teammate pushed a commit while Studio was open (`409 Conflict`), Studio reloads the latest `intent.yaml` and shows a clean field-level conflict prompt instead of overwriting work.
3. **Deterministic Clean Diffs:** Before committing, the server runs `normalizeGraphForYaml()` + `reconcileStructuralDrift()` so YAML formatting stays canonical and git diffs stay minimal and human-readable.
4. **Scoped Schema Grounding:** When linting in Hosted Studio, the backend fetches only the repo's declared `schema_context` files (e.g., `prisma/schema.prisma`, `db/schema.sql`, or files referenced by `schema_ref`) plus Feature 1's org glossary—no full-repo indexing or code execution required.

---

## 5. Managed LLM & BYOK Design

Reuses and extends [server/llm-proxy.ts](../../server/llm-proxy.ts):
* **Managed Quota (Default for Teams):** Included monthly linting & counterexample runs per active seat (e.g., 500 runs/seat/mo, cheap fast models like Gemini Flash / GPT-4o-mini / Claude Haiku), with zero API key setup.
* **Org BYOK (Optional):** Teams that prefer their own OpenAI / Anthropic / Gemini key can configure it once in RailSpec Cloud Settings (encrypted at rest via KMS; never exposed to the browser).
* **Zero Training Guarantee:** Managed LLM requests use zero-data-retention API endpoints and send only `intent.raw`, `schema_context`, and org glossary definitions—never full source repositories.

---

## 6. Cloud API Surface

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/v1/studio/repos/:owner/:repo/specs` | `GET` | List `intent.yaml` / `specs/*.intent.yaml` files on a branch or PR. |
| `/v1/studio/repos/:owner/:repo/spec` | `GET` | Load `intent.yaml`, `baseSha`, resolved org packs/glossary, and optional `base` graph (for PR visual diff). |
| `/v1/studio/repos/:owner/:repo/commit` | `POST` | Validate, normalize, and commit updated `intent.yaml` to an existing branch/PR (checks `baseSha`) or open a new PR. |
| `/v1/studio/repos/:owner/:repo/pr/:num/approve` | `POST` | Submit PR review approval / comment on behalf of the signed-in reviewer. |
| `/v1/studio/llm` | `POST` | Authenticated managed LLM / BYOK proxy for Phase 1 lint, Phase 2 counterexamples, and Phase 3 invariant suggestions. |

---

## 7. Implementation Checklist (When Ready to Build)

1. **Shared Studio UI (`src/App.tsx` & `src/components/`):**
   * Add **Review Mode** view (`ReviewModePanel.tsx`) with plain-English definitions, interactive edge-case cards, and PR diff badges.
   * Add PR diff highlight state to `SpatialCanvas.tsx` (green = added/tightened, red = removed/weakened).
   * Add org glossary autocomplete badge in Phase 1 binding popover.
2. **Hosted Cloud Wrapper:**
   * Repo/branch/PR picker bar, GitHub/GitLab two-way read/commit API with `baseSha` conflict handling, and authenticated `/v1/studio/llm` proxy (managed quota + encrypted BYOK).
   * Free **Stakeholder Reviewer** role wired into Teams auth (detailed next in Feature 6: Foundation).
