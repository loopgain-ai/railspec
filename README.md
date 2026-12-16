<p align="left">
  <img src="integrations/antigravity/assets/logo.svg" width="56" height="56" alt="RailSpec logo" />
</p>

# RailSpec

[![CI](https://github.com/loopgain-ai/railspec/actions/workflows/ci.yml/badge.svg)](https://github.com/loopgain-ai/railspec/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![npm](https://img.shields.io/npm/v/railspec.svg)](https://www.npmjs.com/package/railspec)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)

**Executable Intent Studio, deterministic MCP guardrails, and continuous drift verification backed by a single `intent.yaml` IR.**

**Website:** [railspec.dev](https://railspec.dev) · **Interactive Studio (no sign-in required):** [railspec.dev/studio](https://railspec.dev/studio)

English is too ambiguous, code is too brittle—and you can't trust AI agents with raw tool calls. **RailSpec** lives in the gap between the two: turn vague natural language into typed schema bindings, edge-case tests, hard runtime guardrails, and continuous contract drift checks—all stored in one diffable, Zod-validated `intent.yaml` file.

![RailSpec Studio — Phase 1 Typed NL Linter & Live intent.yaml](docs/screenshots/phase1-typed-nl.png)

<details>
<summary>More screenshots: Runtime Guardrails Simulator & Bidirectional Spatial Canvas</summary>

#### Phase 3 — Deterministic Runtime Guardrails & Tool-Call Simulator
![RailSpec Studio — Phase 3 Guardrails & Simulator](docs/screenshots/phase3-guardrails.png)

#### Phase 4 — Bidirectional Spatial Canvas
![RailSpec Studio — Phase 4 Spatial Canvas](docs/screenshots/phase4-spatial-canvas.png)

</details>

---

## Why RailSpec?

Most AI workflows either rely on wishful prompting (*"please don't email more than 500 users"*) or force you to hand-write rigid boilerplate before you've even nailed down the edge cases.

RailSpec gives you **four core tools + continuous drift verification on top of one open Intermediate Representation (`intent.yaml` · IR v0.1)**:

| Step | Tool | Problem Solved | IR Block / Action |
| --- | --- | --- | --- |
| **1** | **Typed NL Linter** | Prompts & specs hide fuzzy words (*"active users"*, *"almost over"*) | `intent` + `bindings[]` |
| **2** | **Counterexample Engine** | Edge cases only show up in production | `assertions[]` |
| **3** | **Deterministic Guardrail Runtime** | Agents shouldn't self-police tool calls | `invariants[]` |
| **4** | **Bidirectional Spatial Canvas** | Complex rules become unreadable as walls of text | `layout.nodes[]` |
| **5** | **Contract Drift Verification** | Specs, schemas, tests, and invariants silently fall out of sync | `railspec drift` / `intent_check_drift` |

From one `intent.yaml`, RailSpec compiles ready-to-use artifacts:
* **`<id>.intent.yaml`** — Version-controlled source of truth (round-trips cleanly with the Studio).
* **`<id>.spec.md`** — Unambiguous Markdown brief (including `schema_context`) for engineers and coding agents.
* **`<id>.test.ts` / `test_<id>.py`** — Runnable **Vitest** (JS/TS) or **pytest** (Python) suites enforcing every locked Phase 2 edge case (with optional `intent.entrypoint` for zero-edit imports), plus multi-language `testPath` and on-disk `file#symbol` drift verification.

At runtime, RailSpec enforces `invariants[]` in **pure deterministic TypeScript** (no `eval`, no LLM-in-the-loop) — including conditional rules (`when: "env == 'prod'"`), token-aware shell command rules (`command !invokes 'git push --force'` without false positives on `grep`/`echo`/commit messages), bounded regex matching (`!matches`), and portable tool scopes (`tools: ["file_write"]`, `["shell"]`) — via an MCP server, a transparent upstream MCP proxy, or `PreToolUse` agent hooks.

### What an `intent.yaml` looks like

```yaml
version: "0.1"
id: "trial-expiry-notifier"
intent:
  raw: "Notify active users when their trial is almost over."
bindings:
  - id: "bind-2"
    phrase: "active users"
    type: "query_filter"
    schema_ref: "db.users.last_login_at"
    definition: "last_login_at >= NOW() - INTERVAL '7 days' AND status = 'trial'"
assertions:
  - id: "edge-01"
    scenario: "User already upgraded to a paid plan"
    input: { status: "active_paid", last_login_at: "-2h", trial_ends_at: "+24h" }
    expected: { action: "skip", reason: "already_paid" }
invariants:
  - id: "inv-01"
    rule: "batch_size <= 500"
    on_violation: "halt_and_alert"
  - id: "inv-02"
    rule: "command !invokes 'git push --force'"
    on_violation: "block_call"
```

*(Full example: [`examples/trial-expiry-notifier.intent.yaml`](examples/trial-expiry-notifier.intent.yaml))*

---

## Common Workflows

RailSpec supports two complementary ways to organize `intent.yaml` files—you can use either on its own or combine both in the same repository:

* **Repo-level `intent.yaml` (brand-new or existing projects):** Place an `intent.yaml` at the repository root to define ongoing safety guardrails (such as blocking destructive shell commands, table drops, or batch-size limits) and core domain bindings.
  * *Brand-new repos:* Seed `intent.yaml` before writing your first line of code so every agent session starts with clear boundaries and verifiable contracts.
  * *Existing repos:* Add `intent.yaml` retroactively to bind key domain concepts to your existing schemas/types, enforce `PreToolUse` guardrails on agent tool calls, and run drift checks in CI.
* **Per-feature spec (`specs/<feature>.intent.yaml`):** When adding a new feature or workflow to an existing codebase, create a scoped spec before coding—bind ambiguous phrases to real workspace schemas (`file#symbol` or `table.column`), lock concrete edge cases into `assertions[]`, compile `.spec.md` and `.test.ts` / `test_*.py`, implement the feature, and run `railspec drift` / `intent_check_drift` to verify zero contract drift.

---

## Quick Start

Requires **Node.js ≥ 20**. Published on npm as [`railspec`](https://www.npmjs.com/package/railspec) with both the CLI (`railspec`) and MCP server (`railspec-mcp`) binaries included.

### 1. CLI & CI (`npx railspec`)

```bash
# Initialize a new intent.yaml spec in your repo
npx railspec init

# Validate schema & check for structural contract drift
npx railspec validate --spec ./intent.yaml
npx railspec drift --spec ./intent.yaml

# Compile runnable Vitest or pytest edge-case suites
npx railspec compile --spec ./intent.yaml --format vitest
npx railspec compile --spec ./intent.yaml --format pytest

# Evaluate a tool call deterministically
npx railspec guard --spec ./intent.yaml \
  --tool email.send_template \
  --payload '{"batch_size": 650}'
```

### 2. Wire into AI coding agents (Zero API Key Needed)

When installed in **Antigravity, Claude Code, Claude Desktop, OpenAI Codex, or Grok Build/Cursor**, your coding agent *is* the LLM—no external `LLM_API_KEY` is required. The agent reads your real workspace schemas, resolves ambiguities and edge cases with you, persists `intent.yaml` via MCP tools, enforces `PreToolUse` guardrails, and runs Tier 1 + Tier 2 drift checks.

* **Antigravity** (embedded side-pane Studio via MCP Apps + `PreToolUse` hook + rules & skill):
  ```bash
  npx railspec setup antigravity --install ~/.gemini/config/plugins/railspec
  ```
* **Claude Code & Claude Desktop** (per-project `.mcp.json`, `PreToolUse` hook, `/railspec` slash command, or global Claude Desktop MCP setup):
  ```bash
  # One-line per-project setup (Claude Code CLI & Claude Desktop Code tab)
  npx railspec setup claude --install /path/to/your/repo

  # One-line global Claude Desktop app setup (claude_desktop_config.json)
  npx railspec setup claude-desktop --install
  ```
* **OpenAI Codex** (portable Agent Skill `.agents/skills/railspec/`, `AGENTS.md`, and MCP server config):
  ```bash
  npx railspec setup codex
  ```
* **Grok Build/Cursor** (`.cursor/mcp.json` and `.cursor/rules/railspec.mdc`):
  ```bash
  npx railspec setup cursor --install /path/to/your/repo
  ```

### 3. Run as an MCP server or transparent guardrail proxy

```bash
# Run RailSpec as a standalone 5-step MCP server (with embedded MCP App Studio UI & audit log)
npx railspec mcp --spec ./intent.yaml

# Or wrap ANY existing stdio MCP server to enforce intent.yaml invariants on every upstream tools/call
npx railspec mcp --spec ./intent.yaml -- <upstream-mcp-cmd> [args...]
```

### 4. Try or run the Interactive Studio

* **Hosted (zero install, no sign-in):** Open **[railspec.dev/studio](https://railspec.dev/studio)** in your browser.
* **Local from source:**
  ```bash
  git clone https://github.com/loopgain-ai/railspec.git
  cd railspec
  npm install
  npm run dev
  ```
  No API key required. The Studio boots immediately in **Offline Demo Mode** with built-in templates (`trial-expiry-notifier` and `refund-approval`), `localStorage` autosave, a live Tool-Call Guardrail Simulator, Spatial Canvas drift highlights, and `intent.yaml` import/export.

**Optional — Standalone Browser Live LLM Proxy Mode:**
Only needed if you want arbitrary-prompt linting directly in the standalone web browser without an AI coding agent host. Copy `.env.example` to `.env` and set `LLM_API_KEY` (plus optional `LLM_BASE_URL` and `LLM_MODEL`). Your key stays strictly server-side behind `/api/llm` and is never bundled into client JavaScript.

---

## Deploying a Live Demo

RailSpec works out of the box as a zero-install live demo in **Offline Demo Mode** (and optionally supports live LLM calls if you configure `LLM_API_KEY` as a server-side secret):

* **Cloudflare Pages:** Connect the repo with build command `npm run build` and output directory `dist`. [`functions/api/llm/[[path]].ts`](functions/api/llm/%5B%5Bpath%5D%5D.ts) serves `/api/llm` and `/api/llm/status`.
* **Vercel:** Connect the repo with build command `npm run build` and output directory `dist`. [`vercel.json`](vercel.json) and [`api/llm.ts`](api/llm.ts) (`GET`/`POST` Web handlers reading `process.env.LLM_API_KEY`) serve `/api/llm` and `/api/llm/status`.

---

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the RailSpec web Studio in dev mode |
| `npm run build` | Typecheck (`src`, `server`, `api`, `functions`, `mcp`, `cli`), build web Studio, MCP App UI, CLI, and MCP server |
| `npm run preview` | Preview the production web build locally |
| `npm run railspec -- --help` | Run the RailSpec CLI (`init`, `validate`, `compile`, `drift`, `guard`, `hook`, `mcp`, `setup`) |
| `npm test` | Run end-to-end tests (YAML IR, drift detection, LLM proxy + Vercel/Cloudflare adapter, MCP server & proxy, `PreToolUse` hooks) |

## License & Trademarks

Licensed under the [Apache License, Version 2.0](LICENSE) · Copyright 2026 **LoopGain Technologies Inc.**

See [NOTICE](NOTICE) and [CONTRIBUTING.md](CONTRIBUTING.md). The Apache 2.0 license applies to the source code and does not grant rights to the **RailSpec** or **LoopGain** trademarks or logos.
