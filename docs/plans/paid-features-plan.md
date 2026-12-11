# RailSpec Paid Features Plan & Teams Tier Roadmap

> **Status:** Active Master Plan (`paid_features_design` branch)  
> **Current Scope:** **Teams Tier** (designing each feature individually before implementation)  
> **Open-Core Principle:** Never cripple the Apache 2.0 single-repo, local execution loop (CLI, MCP server/proxy, `PreToolUse` hooks, `intent.yaml`, local Studio). Monetize multi-repo sharing, team collaboration, org-wide enforcement, human approvals, and centralized auditability.

---

## 1. Tier Overview

| Tier | Target | Core Value | Pricing Shape |
| :--- | :--- | :--- | :--- |
| **OSS / Free** | Solo devs & OSS repos | Full CLI, MCP server/proxy, `PreToolUse` hooks, single-repo `intent.yaml`, local Studio | Free (Apache 2.0) |
| **Teams** *(Current Focus)* | Growing eng teams (5–50) | Shared Spec Registry (`extends`), GitHub/GitLab PR Drift Bot, Slack/Teams `require_approval` + waivers, 30–90d centralized audit log, Hosted Studio w/ Git sync | ~$20–$30 / active seat / mo |
| **Enterprise** *(Future)* | Security & platform teams | Org-locked guardrails (non-overridable), Managed/VPC MCP Gateway, SIEM/OTel streaming, 1yr+ immutable audit logs & SOC 2/HIPAA packs, SSO/SCIM/RBAC, self-hosted | Custom annual (seat + gateway volume) |

---

## 2. Teams Tier Feature Breakdown (Work Queue)

Each Teams tier feature will get its own deep-dive architecture & design document under `docs/plans/` before any implementation begins.

| # | Feature | Primary Problem Solved | Design Doc | RailSpec IR | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | **Shared Spec & Guardrail Registry (`extends`)** | Copy-paste drift of domain bindings & safety invariants across multiple repos | [teams-01-shared-spec-registry.md](teams-01-shared-spec-registry.md) | [shared-spec-registry.intent.yaml](../../specs/shared-spec-registry.intent.yaml) | Specced & Audited (M1) |
| **2** | **GitHub / GitLab PR Drift Bot** | Silent contract drift, weakened invariants, and broken `schema_ref`s slipping into `main` | [teams-02-pr-drift-bot.md](teams-02-pr-drift-bot.md) | [pr-drift-bot.intent.yaml](../../specs/pr-drift-bot.intent.yaml) | Specced & Audited (M2) |
| **3** | **HITL `require_approval` Workflows & Time-Boxed Waivers** | Local terminal prompts don't give teams two-person control or auditable exceptions | [teams-03-hitl-approvals-waivers.md](teams-03-hitl-approvals-waivers.md) | [hitl-approvals-waivers.intent.yaml](../../specs/hitl-approvals-waivers.intent.yaml) | Specced & Audited (M3) |
| **4** | **Centralized Team Audit Log (30–90d)** | Local/ephemeral `guardrail_get_audit_log` gives teams zero visibility across devs & agents | [teams-04-team-audit-log.md](teams-04-team-audit-log.md) | [team-audit-log.intent.yaml](../../specs/team-audit-log.intent.yaml) | Specced & Audited (M3) |
| **5** | **Hosted Studio w/ Two-Way Git Sync & PR Review** | Non-devs (PM, Security, Legal) can't review or resolve specs in YAML/IDEs | [teams-05-hosted-studio-git-sync.md](teams-05-hosted-studio-git-sync.md) | [hosted-studio-git-sync.intent.yaml](../../specs/hosted-studio-git-sync.intent.yaml) | Specced & Audited (M4) |
| **6** | **Teams Control Plane Foundation** *(unifying spec)* | Auth, Orgs/Teams, CLI/MCP token auth (`railspec login`), seat metering, shared DB/API boundaries | [teams-06-foundation.md](teams-06-foundation.md) | [teams-control-plane-foundation.intent.yaml](../../specs/teams-control-plane-foundation.intent.yaml) | Specced & Audited (M1) |

---

## 3. Architectural Guardrails for All Teams Features

1. **Preserve the Shared IR (`intent.yaml`):** Any IR additions (e.g., `extends`, lock metadata, approval routing targets) must remain valid, human-diffable YAML, backward-compatible with IR v0.1, and cleanly degraded when run offline in OSS mode.
2. **Offline & Local-First Resilience:** Local `railspec guard`, `railspec drift`, and `PreToolUse` hooks must never silently fail open or block developers due to transient network issues—every networked feature must define explicit caching, timeout, and fail-closed/fail-open semantics.
3. **Deterministic Runtime Boundary:** Phase 3 guardrail evaluation stays pure deterministic TypeScript (no `eval`, no LLM-in-the-loop). Cloud services enrich policy distribution, approval routing, and telemetry—never the determinism of rule evaluation.
4. **Clean OSS ↔ Cloud Separation:** Keep commercial control-plane services cleanly separated from the Apache 2.0 core engine so community contributors and self-hosted OSS users have zero friction.

---

## 4. Deferred to Enterprise Tier (Out of Scope for Now)

Tracked here so Teams designs leave clean extension points without over-engineering today:

* **Org-Locked Non-Overridable Policies** (hard enforcement preventing local override)
* **Managed / VPC MCP Gateway** (server-side proxy wrapping remote MCP servers)
* **SIEM / OpenTelemetry Export** (Datadog, Splunk, S3) & 1yr+ immutable WORM retention
* **Compliance Packs & Evidence Reports** (SOC 2, ISO 27001, HIPAA)
* **SSO (SAML/OIDC), SCIM, Granular RBAC, Self-Hosted Docker/Helm Deployment**
