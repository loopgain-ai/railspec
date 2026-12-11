# Feature 6: Teams Control Plane Foundation (Unifying Architecture)

> **Tier:** Shared Platform underpinning Teams Features 1–5 (with clean extension points for Enterprise)  
> **Status:** Design Ready for Review  
> **Master Plan:** [paid-features-plan.md](paid-features-plan.md)

---

## 1. Proof of Value: Why Designing Foundation Last Paid Off

By designing Features 1–5 first, we avoid building speculative platform abstractions and instead build the **exact minimal control plane** needed to power all five features seamlessly:

* **One GitHub / GitLab App install** powers Feature 1 (Fleet Adoption Matrix), Feature 2 (PR Drift Bot + Org Schema Index), and Feature 5 (Hosted Studio Two-Way Git Sync).
* **One Slack / Microsoft Teams install** powers Feature 3 (Interactive `require_approval` + Waivers) and Feature 4 (`halt_and_alert` / runaway-agent alerts).
* **One CLI login (`npx railspec login`)** powers Feature 1 (`railspec use/sync/publish`), Feature 3 (`railspec waiver`), and Feature 4 (background audit spool flushing).
* **One Ed25519 org keypair** powers offline waiver verification (`<1ms`) with zero extra user setup.

---

## 2. Target Audience & Simplicity Principles

| Audience | What They Care About | Design Rule |
| :--- | :--- | :--- |
| **Developer** | *"Don't make me juggle API keys or break my local repo if we cancel."* | 1-command `npx railspec login` (browser OAuth Device Flow); zero hostage-taking—local `intent.yaml`, `intent.lock.yaml`, and cached packs keep working even offline or after downgrade. |
| **Team Admin / CTO** | *"5-minute onboarding, predictable pricing, don't charge me for inviting a PM."* | 3-step onboarding wizard (Connect GitHub → Connect Slack → Invite Team). Only **3 roles** (`Admin`, `Member`, `Reviewer`), where **`Reviewer` is free & unlimited**. |
| **OSS Community** | *"Keep the core truly open and clean."* | `railspec` remains 100% Apache 2.0; `railspec-cloud` imports the OSS package directly so schemas, diffing, and guardrail evaluation never diverge. |

---

## 3. Identity, Roles & Onboarding

### Just 3 Roles (No Complex RBAC Matrix in Teams)
| Role | Paid Seat? | Capabilities |
| :--- | :--- | :--- |
| **Admin** | Yes | Billing, org settings, GitHub/GitLab & Slack/Teams integrations, approval routes, pack publishing, audit exports, member management. |
| **Member** | Yes | `railspec login`, `use`/`sync`/`publish` packs, request waivers, Hosted Studio Builder Mode, covered by PR Drift Bot & Team Audit Log. |
| **Reviewer** *(Stakeholder)* | **Free** | Hosted Studio **Review Mode** (view specs, resolve edge cases, approve/commit to PRs) + click Approve/Deny on Slack/Teams approval cards. Cannot use CLI/MCP/Registry publishing. |

### CLI & CI Authentication
1. **Interactive Developer Login (`npx railspec login`):**
   * Uses **OAuth 2.0 Device Authorization Flow**: CLI prints a short code & opens `https://railspec.dev/device` → user clicks **Approve** (signed in via GitHub, GitLab, or Google) → CLI receives a short-lived access token + refresh token + org's `Ed25519` public key, stored in OS keychain (fallback: `~/.railspec/credentials.json` with `0600` permissions).
2. **CI / Automation Tokens (`RAILSPEC_TOKEN`):**
   * Scoped tokens (`rsk_live_...`, hashed with SHA-256 at rest) created in Cloud UI with explicit scopes: `registry:read`, `registry:publish`, `audit:write`.
3. **3-Step First-Run Onboarding (Under 5 Minutes):**
   * **Step 1:** Sign in with GitHub/GitLab → create Org (`@<org-slug>`) → auto-generates org `Ed25519` keypair.
   * **Step 2:** Install RailSpec GitHub/GitLab App (lights up PR Drift Bot + Hosted Studio immediately).
   * **Step 3 (Optional):** Connect Slack/Teams (lights up `require_approval` workflows + `halt_and_alert` notifications).

---

## 4. Clean OSS ↔ Cloud Architecture Boundary

```mermaid
flowchart TB
  subgraph OSS["Public Repo: railspec (Apache 2.0)"]
    IR["src/ir/ (schema v0.2, yaml, resolver, lockfile)"]
    ENG["src/engine/ (drift + diffIntentGraphs, compiler)"]
    RT["src/runtime/ (GuardrailEngine, Ed25519 waiver verifier, redact, audit spool)"]
    UI["src/ (Studio UI + Review Mode components)"]
    CLI["cli/ & mcp/ (railspec, railspec-mcp)"]
  end

  subgraph CLOUD["Private Repo: railspec-cloud (Commercial Teams Control Plane)"]
    WEB["Cloud Web App\n(Hosted Studio, Registry UI, Audit Log, Settings)"]
    API["Control Plane API\n(/v1/orgs, /packs, /approvals, /audit, /studio)"]
    BOT["Webhook Workers\n(GitHub/GitLab PR Bot, Slack/Teams Bot)"]
    DB[(Postgres\nMetadata + Partitioned Audit Events)]
    BLOB[(R2 / S3\nImmutable Pack Blobs + Exports)]
  end

  CLOUD -->|imports npm package| OSS
  CLI -->|HTTPS + Bearer Token| API
```

### Why This Split Works
* **Zero logic duplication:** Both local CLI and Cloud PR Bot execute the exact same `diffIntentGraphs()`, `GuardrailEngine`, and Zod schemas from the Apache 2.0 package.
* **Clean Enterprise path:** Self-hosted Enterprise (future) simply packages `railspec-cloud` as a Docker/Helm image with SAML/SCIM and SIEM exporters enabled.

---

## 5. Minimal Unified Data Model (Postgres + Object Storage)

All multi-tenant tables carry `org_id` with Row-Level Security (RLS) enforced at the DB layer:

1. **Identity & Billing:**
   * `orgs` (`id`, `slug`, `name`, `plan`, `stripe_customer_id`, `ed25519_public_key`, `ed25519_private_key_enc`, `byok_llm_key_enc`)
   * `users` & `memberships` (`org_id`, `user_id`, `role: admin|member|reviewer`, `external_slack_id`, `external_github_id`)
   * `api_tokens` (`id`, `org_id`, `name`, `scopes[]`, `token_hash`, `last_used_at`, `expires_at`)
2. **Feature 1 — Registry & Adoption:**
   * `pack_versions` (`id`, `org_id`, `pack_name`, `version`, `sha256`, `blob_key`, `baseline_count`, `published_by`, `created_at`)
   * `repo_adoption` (`org_id`, `repo`, `spec_path`, `pack_name`, `pinned_version`, `active_overrides_json`, `updated_at`)
3. **Feature 2 — Git Integrations & Cross-Repo Index:**
   * `git_installations` (`org_id`, `provider: github|gitlab`, `installation_id`, `settings_json`)
   * `org_schema_index` (`org_id`, `repo`, `spec_path`, `binding_id`, `schema_ref_normalized`)
4. **Feature 3 — Approvals & Waivers:**
   * `approval_routes` (`id`, `org_id`, `name`, `provider: slack|teams`, `channel_id`, `approver_group_id`)
   * `approval_requests` (`id`, `org_id`, `repo`, `invariant_id`, `actor_user_id`, `status`, `slack_message_ts`, `decided_by`, `waiver_expires_at`, `created_at`)
5. **Feature 4 — Audit Log (Monthly Partitioned):**
   * `audit_events_YYYY_MM` (`org_id`, `event_id`, `timestamp`, `repo`, `source`, `agent`, `actor`, `event_type`, `tool`, `invariant_id`, `decision`, `waiver_id`, `evaluated_fields_json`)
   * *Retention:* Automated daily cron drops partitions older than 30d / 90d (`DROP TABLE` — instant, zero vacuum overhead).

---

## 6. Pragmatic Tech Stack & Billing Rules

### Recommended Stack (Matches Existing RailSpec Footprint)
* **Frontend (Web App + Hosted Studio):** Existing React + Vite + Tailwind v4 app on **Cloudflare Pages** (or Vercel).
* **API & Webhook Workers:** TypeScript (Hono) on **Cloudflare Workers** or **Fly.io** (stateless, low-latency global edge for Registry & webhooks).
* **Database:** Managed **Postgres** (Supabase or Neon) for relational metadata + partitioned audit log.
* **Object Storage:** **Cloudflare R2** (zero egress fees for Registry pack downloads + CSV/JSON audit exports).
* **Auth & Billing:** **WorkOS** or **Clerk** (GitHub/GitLab/Google OAuth now, drop-in Enterprise SAML/SCIM later) + **Stripe Billing**.

### Trust-First Billing & Graceful Downgrade Rules
* **Seat Counting:** Only `Admin` and `Member` roles are billed (~$25/seat/mo monthly, ~$20/seat/mo annual). `Reviewer` seats are always free.
* **Never Break Guardrails on Billing Hiccups:**
  * Soft limits on managed LLM quota & audit volume (warn admin via email/banner + 14-day grace period; never hard-fail a developer's `PreToolUse` hook).
  * If a team cancels/downgrades to Free: all local `intent.yaml`, `intent.lock.yaml`, cached packs, and local CLI/MCP/hooks **continue running indefinitely**. Cloud features (new publishes, PR Bot, Slack approvals, Hosted Studio Git sync) simply pause cleanly.

---

## 7. End-to-End Teams Build Order (Recommended Phasing)

| Milestone | Scope | Unlocks |
| :--- | :--- | :--- |
| **M1 — Foundation + Registry** | Auth/Orgs (`railspec login`), Stripe, Feature 1 (`extends` + `railspec use/publish/sync` + Pack Catalog) | First billable Teams value: shared org specs & guardrails across repos. |
| **M2 — PR Drift Bot** | GitHub App + `diffIntentGraphs` + Sticky PR comments + Org Schema Index + Adoption Matrix | Viral team visibility on every PR; auto-populates M1's Adoption Matrix. |
| **M3 — Approvals + Audit Log** | Slack App + `require_approval` Ed25519 waivers (Feature 3) + Local Spool & 30–90d Audit UI (Feature 4) | Closes security/governance loop (two-person control + searchable trail). |
| **M4 — Hosted Studio Git Sync** | Review Mode UI + Two-Way Git Sync + Managed LLM/BYOK + Free Stakeholder Reviewers (Feature 5) | Expands adoption beyond engineering to PM, Finance, and Security. |
