# Feature 4: Centralized Team Audit Log (30–90d)

> **Tier:** Teams (local persistent `~/.railspec/audit.jsonl` + `railspec audit tail` free in OSS)  
> **Status:** Design Ready for Review  
> **Master Plan:** [paid-features-plan.md](paid-features-plan.md)

---

## 1. Proof of Value: Why This Feature Earns Its Place

### The Concrete Pain (Total Blindness Today)
In today's codebase ([mcp/guardrail-server.ts](../../mcp/guardrail-server.ts)), `auditLog` is an **in-memory array capped at 200 entries** inside a single MCP process—it disappears the moment the editor restarts, and `railspec hook` (`PreToolUse`) persists nothing at all. For a team running AI agents across 10–50 engineers:

1. **No Signal on Rule Quality:** Leads can't tell whether guardrails are catching real mistakes, sitting unused, or firing 50 false positives a day and frustrating developers.
2. **No Post-Incident Forensics:** When an agent-assisted change causes an outage or billing spike, there is no unified trail of *which agent*, *which tool*, *which rule*, and *who approved the waiver*.
3. **Security Questionnaire Friction:** Even small teams now get asked by enterprise customers and SOC 2 auditors: *"How do you monitor and govern AI coding agents with access to your codebase and production tools?"*

### Why Teams Will Pay (Without Developers Hating It)
* **Privacy-by-default ("Governance Events, Not Spyware"):** By default, RailSpec logs **guardrail violations, approvals, waivers, and PR regressions**—plus lightweight daily *counts* of allowed checks—rather than recording every benign file read or shell command.
* **Client-side secret & code redaction** before any byte leaves the laptop.
* **Zero hot-path latency** via a local append-only spool + background batch flush.
* **Actionable UI built for Eng Leads** (clickable filters + noisy-rule detection + 1-click CSV/JSON export), not a complex SIEM query language.

---

## 2. Target Audience & Simplicity Principles

| Audience | What They Want | Design Rule |
| :--- | :--- | :--- |
| **Developer** | *"Don't slow down my agent, don't leak my secrets or source code, and don't spy on my terminal."* | `<1ms` local spool write; strip file contents & secrets client-side; `exceptions_and_governance` default mode; `railspec audit preview` shows exact outbound JSON. |
| **Eng Lead / Security** | *"Show me what was blocked, who waived what, and which rules are noisy—in 10 seconds."* | Clickable filter pills (Outcome, Repo, Rule, Agent, Actor, Time Range) + 3 health summary cards + 1-click CSV/JSON export. |
| **On-Call / Ops** | *"Tell me immediately if a runaway agent is hammering a `halt_and_alert` rule."* | Built-in Slack/Teams alert for `halt_and_alert` events or repeated blocks (e.g., 5+ blocks in 2 minutes). |

---

## 3. Privacy-First Capture Modes & Client-Side Redaction

### Capture Modes (Configured Org-Wide or Per-Repo in Cloud UI)
1. **`governance_only` (Default — Recommended):**
   * Ships full redacted events for: `block_call`, `halt_and_alert`, `require_approval`, waiver grants/uses/revocations, pack publishes, and PR guardrail regressions.
   * Ships aggregated **hourly/daily allow counts** (`{ repo, agent, allowed_count: 142 }`) so teams can verify hook coverage without logging individual benign commands.
2. **`high_risk_tools` (Optional):**
   * Logs both allowed and blocked calls for specific sensitive tool prefixes (e.g., `stripe.*`, `db.*`, `terraform.*`), while keeping everything else in `governance_only`.

### Mandatory Client-Side Redaction (`src/runtime/redact.ts`)
Before an event is written to the local spool or sent to RailSpec Cloud:
* **Never send source code bodies:** Fields like `content`, `new_string`, `old_string`, `patch`, `file_contents` are replaced with `"[REDACTED: 1,420 bytes]"`.
* **Never send credentials:** Keys matching `token|secret|password|passwd|api_key|apikey|authorization|cookie|private_key` and values matching known secret formats (`sk-...`, `ghp_...`, `AKIA...`, JWTs) are replaced with `"[REDACTED]"`.
* **Preserve rule-relevant context:** Keep `tool`, relative `path`, truncated/redacted `command` (max 256 chars), and the exact scalar field evaluated by the violated invariant (e.g., `batch_size: 850`, `amount_cents: 85000`).
* **Full transparency:** Developers can run `railspec audit preview` locally to inspect the exact redacted payload structure.

---

## 4. Event Schema (Unified Across Hooks, MCP, CLI & Cloud)

```json
{
  "event_id": "evt_01J...",
  "timestamp": "2026-12-10T19:40:12.418Z",
  "org_id": "org_...",
  "repo": "acme/billing",
  "spec_id": "refund-approval",
  "source": "pre_tool_use | mcp_proxy | cli_guard | pr_bot | approval_service",
  "agent": "claude-code | cursor | antigravity | codex | ci | unknown",
  "actor": "alex@acme.com",
  "event_type": "guardrail_blocked | guardrail_halted | approval_requested | waiver_granted | waiver_used | waiver_revoked | pr_regression",
  "tool": "stripe.create_refund",
  "invariant_id": "@acme/prod-safety::large-refund",
  "rule": "amount_cents <= 25000",
  "decision": "block_call | halt_and_alert | require_approval | allow_via_waiver",
  "waiver_id": "wvr_01J...",
  "approver": "maria@acme.com",
  "evaluated_fields": { "amount_cents": 85000 },
  "latency_ms": 1.4
}
```

---

## 5. Zero-Latency Ingestion Architecture (Local Spool + Background Flush)

`railspec hook` must never block waiting on HTTP requests.

```mermaid
flowchart LR
  HOOK["PreToolUse / CLI / MCP\n(<1ms)"] -->|Append redacted NDJSON| SPOOL["Local Bounded Spool\n~/.railspec/audit-spool.jsonl"]
  SPOOL -->|Detached background flusher\nor MCP 10s interval| API["RailSpec Cloud\nPOST /v1/audit/events\n(gzipped batch)"]
  API --> DB["Partitioned Time-Series Table\n(30d / 90d TTL)"]
  API -->|halt_and_alert or spike| ALERT["Slack / Teams Alert"]
  DB --> UI["Teams Audit Log UI\n+ CSV/JSON Export"]
```

### Resilience Guarantees
* **Zero hot-path overhead:** `fs.appendFileSync` takes `<0.5ms`. Flushing happens out-of-band via a detached background process (`unref()`) or the persistent `railspec-mcp` event loop.
* **Offline & retry safety:** If offline, events stay in `~/.railspec/audit-spool.jsonl` (bounded to 5 MB / 10,000 events with FIFO rotation) and batch-upload automatically once connectivity returns.
* **Idempotent ingestion:** Every event carries a client-generated ULID (`event_id`); Cloud deduplicates on `(org_id, event_id)` so retries never create duplicate log entries.
* **OSS Upgrade Included:** Replacing the 200-entry in-memory array in `mcp/guardrail-server.ts` with a persistent local `~/.railspec/audit.jsonl` + `railspec audit tail` immediately upgrades the free OSS experience too!

---

## 6. Teams Web UI & Retention

### Retention (Teams Tier)
* **30 days** default on Teams Base, **90 days** on Teams Plus (automatic daily partition pruning; 1yr+ WORM & SIEM/OTel streaming stay cleanly reserved for Enterprise).

### Three Actionable Summary Cards (Above the Log Feed)
1. **Blocked & Waived (7d):** Quick trend line of prevented incidents + active waivers.
2. **Noisy Rule Detector:** Highlights any invariant with a high block/waiver rate so teams can refine overly broad rules before devs get frustrated.
3. **Active Hook Coverage:** Lists connected repos and whether hooks/MCP reported evaluations in the last 7 days (spotted via lightweight allow-count heartbeats).

### Instant Filtering & Export
* Clickable filter pills: **Event Type**, **Repo**, **Rule / Pack**, **Agent**, **Actor**, **Date Range**.
* **1-click Export (CSV / JSON)** of any filtered query for SOC 2 auditors or incident post-mortems.
* **Real-Time Runaway-Agent Alert:** Optional Slack/Teams notification if `halt_and_alert` triggers OR if the same agent hits `block_call` 5+ times within 2 minutes.

---

## 7. CLI & Cloud API Surface

### CLI Commands
| Command | Purpose |
| :--- | :--- |
| `railspec audit tail [--limit 20]` | View recent local guardrail decisions (persisted across restarts; works free in OSS). |
| `railspec audit preview` | Inspect the exact redacted JSON payload format sent to RailSpec Cloud. |
| `railspec audit flush` | Manually flush the local spool to RailSpec Cloud (useful in CI jobs). |

### Cloud API Endpoints
| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/v1/audit/events` | `POST` | Ingest gzipped batch of redacted audit events + aggregated allow counts (idempotent by `event_id`). |
| `/v1/orgs/:org/audit/events` | `GET` | Paginated, filtered query for the Teams UI. |
| `/v1/orgs/:org/audit/summary` | `GET` | Powers the 3 Health Cards (blocked/waived counts, noisy rules, hook coverage). |
| `/v1/orgs/:org/audit/export` | `POST` | Generates downloadable CSV/JSON export for the current filter. |

---

## 8. Implementation Checklist (When Ready to Build)

1. **OSS Core (`src/runtime/redact.ts` & `src/runtime/audit.ts`):**
   * Extract & harden the secret/code redactor from `mcp/guardrail-server.ts` into a shared module.
   * Replace the ephemeral 200-entry in-memory log with a bounded local NDJSON store + `railspec audit tail|preview`.
2. **CLI & MCP (`cli/intent-cli.ts` & `mcp/guardrail-server.ts`):**
   * Emit redacted events from `railspec hook`, `railspec guard`, and `railspec-mcp` into the local spool with detached background flushing when logged into a Teams org.
3. **Cloud Audit Service:**
   * Batch ingestion endpoint (`POST /v1/audit/events`), time-partitioned Postgres storage (30d/90d retention), runaway-agent Slack alert trigger, Teams Audit Log UI + CSV/JSON export.
