# Feature 3: HITL `require_approval` Workflows & Time-Boxed Waivers

> **Tier:** Teams (local self-prompt `force_ask` / `ask` remains free in OSS)  
> **Status:** Design Ready for Review  
> **Master Plan:** [paid-features-plan.md](paid-features-plan.md)

---

## 1. Proof of Value: Why This Feature Earns Its Place

### The Concrete Pain (Why Local `require_approval` Isn't Enough for Teams)
RailSpec's IR already defines `on_violation: "require_approval"` ([src/ir/schema.ts](../../src/ir/schema.ts)), and `cli/intent-cli.ts` translates it to `force_ask` (Antigravity) or `ask` (Claude Code). On a real team, that breaks down in three ways:

1. **Zero Two-Person Control:** Local `ask` only prompts *the same developer who is already running the agent*. If a junior dev or an agent triggers a `$50,000` refund or a `10,000`-user email blast, they can blindly click "Allow" with no peer/finance/security check.
2. **Broken for Background & CI Agents:** Autonomous agents running in CI, Slack bots, or overnight tasks have no terminal user to click "Allow"—so `require_approval` either hangs or dead-ends.
3. **Permanent "Temporary" Edits to `intent.yaml`:** When an engineer legitimately needs an exception (e.g., a one-time migration or incident fix), today they have to edit `intent.yaml` to loosen the guardrail—and half the time forget to tighten it back after the incident.

### Why Teams Will Pay
* **Real two-person control in Slack / Microsoft Teams** in 1 click—no switching to a separate web dashboard.
* **Time-boxed waivers that auto-expire**—guardrails automatically snap back shut after 15m or 2h, eliminating permanent guardrail erosion.
* **Zero manual token copy-paste**—approved waivers sync automatically to the developer's CLI/MCP session and are verified cryptographically offline.

---

## 2. Target Audience & Simplicity Principles

| Audience | What They Want | Design Rule |
| :--- | :--- | :--- |
| **Approver** (Tech Lead / Finance / On-Call) | Decide in **5 seconds from Slack/Teams** without opening a terminal or dashboard. | Plain-English card showing *Who*, *What action*, *Which rule*, *Exact risky value* (redacted for secrets), and 3 clear buttons: **Approve Once**, **Approve 2h**, **Deny**. |
| **Developer** (Using Claude Code / Cursor / Antigravity) | Don't get blocked forever or copy-paste ugly JWTs. | Clear status message with request ID; once approved in Slack, just retry—CLI auto-fetches & verifies the signed waiver. |
| **Spec Author** | Don't hardcode Slack channel IDs or webhook URLs in `intent.yaml`. | Reference a clean named route (`route: "finance-leads"`); map routes to Slack/Teams channels once in RailSpec Cloud UI. |

---

## 3. IR Addition (`intent.yaml` · Clean & Secret-Free)

Extend `InvariantSchema` with an optional `approval` block:

```yaml
invariants:
  - id: "large-refund"
    rule: "amount_cents <= 25000"
    on_violation: "require_approval"
    tools: ["stripe.create_refund"]
    approval:
      route: "finance-leads"      # Named route configured in RailSpec Cloud UI
      allow_self_approval: false  # Enforced server-side (default: false for team routes)
      max_waiver_ttl: "2h"        # Caps how long an approver can grant a waiver
```

* **Graceful OSS Degradation:** If `approval` is omitted—or if a user runs offline/OSS without RailSpec Cloud—`require_approval` behaves identically to today (local `force_ask` / `ask`).
* **Zero secrets in Git:** Slack/Teams channel IDs, responder groups, and escalation rules live in RailSpec Cloud under the named route `"finance-leads"`.

---

## 4. Runtime Flow (Solving the `PreToolUse` Timeout Trap)

### The Technical Constraint We Must Respect
Coding-agent `PreToolUse` hooks (`railspec hook`) have short execution timeouts (~30–60s). If a hook blocks synchronously waiting for a human in Slack who takes 4 minutes to respond, the agent hook will time out and fail.

### Dual-Mode Execution (Fast Wait + Seamless Async Waiver)

```mermaid
sequenceDiagram
  participant Agent as AI Agent (PreToolUse / MCP)
  participant Local as RailSpec Local Runtime
  participant Cloud as RailSpec Cloud
  participant Slack as Approver (Slack / Teams)

  Agent->>Local: Tool call violates require_approval rule
  Local->>Local: Check ~/.railspec/waivers/ for valid signed Ed25519 waiver
  alt Valid Waiver Found (<1ms, offline)
    Local-->>Agent: ALLOW (waiver ID logged)
  else No Waiver
    Local->>Cloud: POST /v1/approvals (tool, redacted payload, rule, actor)
    Cloud->>Slack: Post Interactive Card (Approve Once / 2h / Deny)
    Local->>Cloud: Short poll (up to 15s for hook, 60s for MCP proxy)
    alt Approved quickly
      Slack->>Cloud: Click "Approve Once"
      Cloud-->>Local: Signed Ed25519 Waiver Token
      Local-->>Agent: ALLOW (seamless, zero retry!)
    else Still pending after short wait
      Local-->>Agent: DENY (Pending): "Approval REQ-4821 sent to #finance-approvals. Retry once approved."
      Note over Slack,Cloud: 3 minutes later, approver clicks "Approve (2h)"
      Slack->>Cloud: Click "Approve (2h)"
      Cloud->>Slack: DM requester: "REQ-4821 approved (valid 2h)"
      Agent->>Local: Developer/Agent retries tool call
      Local->>Cloud: Pull newly approved waiver (cached locally)
      Local-->>Agent: ALLOW (verified locally for next 2h)
    end
  end
```

### Why This UX Feels Effortless
1. **If the approver is at their desk (<15s):** The tool call just *succeeds* in the same turn—zero retry needed.
2. **If the approver takes 5 minutes:** The agent never hits a cryptic hook timeout; it gets a clear pending ID (`REQ-4821`), the dev gets a Slack DM the second it's approved, and retrying immediately succeeds.
3. **Proactive "Break-Glass" Waivers (Before Starting Work):**
   ```bash
   npx railspec waiver request \
     --rule max-email-batch \
     --ttl 2h \
     --reason "Q4 launch announcement (INC-412)"
   ```
   Engineers doing planned maintenance or incident response can get a 2-hour waiver up front instead of hitting guardrails mid-task.

---

## 5. Approver UX (Slack & Microsoft Teams Card)

Approvers should never have to decode raw JSON payloads or YAML syntax. RailSpec renders a scannable, redacted card:

> **🛡️ Approval Requested (`REQ-4821`)**  
> **Who:** `@alex` (via Claude Code) in **`acme/billing`**  
> **Rule triggered:** `amount_cents <= 25000` (`large-refund`)  
> **Attempted action:** `stripe.create_refund`  
> **Triggered value:** `amount_cents: 85000` ($850.00)  
> **Reason:** *"Enterprise customer prorated cancellation (ZD-9914)"*
>
> `[ ✅ Approve Once (15m) ]`  `[ ⏱️ Approve for 2 Hours ]`  `[ ❌ Deny ]`

* **Automatic Secret Redaction:** Before leaving the developer's machine, the CLI redacts sensitive keys (`token`, `secret`, `password`, `api_key`, `authorization`, high-entropy strings) so credentials never enter RailSpec Cloud or Slack.
* **One-Click Revoke:** After approving a 2-hour waiver, the Slack message updates to show `✅ Approved by @maria (expires 20:45)` with a `[ 🛑 Revoke Early ]` button in case something goes wrong.

---

## 6. Security & Cryptographic Waiver Model

To guarantee waivers cannot be forged or silently extended locally:

* **Signed Ed25519 Waiver Token** (stored in `~/.railspec/waivers/<id>.json`):
  ```json
  {
    "waiver_id": "wvr_01J...",
    "org_id": "org_...",
    "repo": "acme/billing",
    "invariant_id": "large-refund",
    "actor": "alex@acme.com",
    "approver": "maria@acme.com",
    "scope": "once | timeboxed",
    "payload_hash": "sha256-...",
    "expires_at": "2026-12-10T21:00:00Z",
    "reason": "Enterprise customer prorated cancellation",
    "signature": "ed25519-..."
  }
  ```
* **Deterministic Local Verification (`<1ms`):** `GuardrailEngine` checks:
  1. Valid `Ed25519` signature against the org's public key (synced in `intent.lock.yaml` / CLI config).
  2. `now < expires_at`.
  3. Matches `repo`, `invariant_id`, and `actor`.
  4. If `scope === "once"`, matches `payload_hash` and marks nonce consumed.
* **Server-Side Self-Approval Block:** If `allow_self_approval: false`, RailSpec Cloud rejects any Slack/Teams click where `approver_identity === requester_identity` with an ephemeral Slack toast (*"Self-approval is disabled for this rule"*).
* **Fail-Closed When Offline:** If the developer is offline and has no valid cached waiver, `require_approval` with a team `route` **fails closed** (never silently downgrades to self-approve unless `offline_fallback: "local_ask"` is explicitly opted into on low-risk rules).

---

## 7. CLI & Cloud API Surface

### CLI Commands
| Command | Purpose |
| :--- | :--- |
| `railspec waiver request --rule <id> --ttl <dur> --reason "..."` | Proactively request a time-boxed waiver from Slack/Teams. |
| `railspec waiver list` | Show active local waivers and remaining TTLs. |
| `railspec waiver revoke <id>` | Voluntarily revoke an active waiver early. |

### Cloud API Endpoints
| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/v1/approvals` | `POST` | Create approval request, dispatch Slack/Teams interactive message. |
| `/v1/approvals/:id` | `GET` | Poll status (`pending`, `approved` + signed waiver, `denied`, `expired`). |
| `/v1/approvals/:id/decide` | `POST` | Webhook target for Slack/Teams button clicks (verifies Slack signing secret + approver RBAC + self-approval rule). |
| `/v1/waivers/:id/revoke` | `POST` | Revoke an active waiver (published to short-TTL revocation check / audit log). |

---

## 8. Implementation Checklist (When Ready to Build)

1. **OSS Core (`src/ir/schema.ts` & `src/runtime/guardrail.ts`):**
   * Add optional `approval: { route, allow_self_approval, max_waiver_ttl, offline_fallback }` to `InvariantSchema`.
   * Add `WaiverVerifier` (pure Ed25519 verification using Node built-in `node:crypto`, zero heavy dependencies) into `GuardrailEngine.evaluate()`.
   * Add payload secret redactor before outbound network calls.
2. **CLI & MCP (`cli/intent-cli.ts` & `mcp/guardrail-server.ts`):**
   * Wire dual-mode approval wait + local waiver cache (`~/.railspec/waivers/`) into `railspec hook`, `railspec guard`, and MCP proxy.
   * Add `railspec waiver request|list|revoke`.
3. **Cloud Approval Service:**
   * Named approval routes UI (Slack App OAuth + Microsoft Teams bot), interactive card builder, Ed25519 waiver signer, self-approval enforcement, and automatic emission of approval/denial/waiver events into Feature 4's Audit Log.
