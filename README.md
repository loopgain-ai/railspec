<p align="left">
  <img src="integrations/antigravity/assets/logo.svg" width="56" height="56" alt="RailSpec logo" />
</p>

# RailSpec

[![CI](https://github.com/loopgain-ai/railspec/actions/workflows/ci.yml/badge.svg)](https://github.com/loopgain-ai/railspec/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![npm](https://img.shields.io/npm/v/railspec.svg)](https://www.npmjs.com/package/railspec)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)

**RailSpec makes your intentions executable.** Turn feature specs and repo-wide rules into tests, guardrails and drift checks your coding agent can't skip.

**Website:** [railspec.dev](https://railspec.dev) · **Docs:** [railspec.dev/docs](https://railspec.dev/docs) · **Interactive Studio (no sign-in required):** [railspec.dev/studio](https://railspec.dev/studio)

Describe a feature in plain English, and your coding agent maps the fuzzy words to your real schema and works out the edge cases with you in one diffable, Zod-validated `intent.yaml`. **RailSpec** compiles that into Vitest or pytest tests, blocks rule-breaking tool calls and test tampering (`diff-gate`) before they run with deterministic guardrails (no LLM in the loop), and flags drift between spec and code in CI. The Executable Intent Studio lets you see and edit all of it visually.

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

At runtime, RailSpec enforces `invariants[]` in **pure deterministic TypeScript** (no `eval`, no LLM-in-the-loop) — including conditional rules (`when: "env == 'prod'"`), token-aware shell command rules (`command !invokes 'git push --force'` without false positives on `grep`/`echo`/commit messages), bounded regex matching (`!matches`), and portable tool scopes (`tools: ["file_write"]`, `["shell"]`) — via an MCP server, a transparent upstream MCP proxy (`railspec mcp -- <upstream>`), or native `PreToolUse` agent hooks on Claude Code and Antigravity. OpenAI Codex and Cursor do not expose native `PreToolUse` file hooks; they rely on MCP, the upstream proxy, and CI `railspec diff-gate`.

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

## Documentation

Read the full reference documentation online at **[railspec.dev/docs](https://railspec.dev/docs)** or browse the Markdown guides directly in [`docs/`](docs/README.md):

| Guide | What It Covers |
| --- | --- |
| **[`intent.yaml` Schema Reference](docs/intent-yaml.md)** · ([web](https://railspec.dev/docs/intent-yaml)) | Complete IR v0.1 / v0.2 reference: `intent`, `bindings[]`, `assertions[]`, `invariants[]`, `entrypoint`, `layout`, and repo vs. per-feature specs. |
| **[Deterministic Guardrails](docs/guardrails.md)** · ([web](https://railspec.dev/docs/guardrails)) | Rule DSL (`<field> <op> <value>`), all 16 operators, token-aware `!invokes`, conditional `when`, `required`, portable `tools` groups (`shell`, `file_write`, `file_read`), and `on_violation` severity. |
| **[CLI, MCP Server & Agent Setup](docs/cli-and-mcp.md)** · ([web](https://railspec.dev/docs/cli)) | Every `railspec` CLI command & flag, all 13 `railspec-mcp` tools, upstream MCP proxy mode, local Studio server, and agent integrations. |
| **[Drift, Test Compilation & `diff-gate`](docs/drift-and-verification.md)** · ([web](https://railspec.dev/docs/drift-and-diff-gate)) | Compiling Vitest/pytest/Markdown, `@railspec-generated` provenance headers, Tier 1 & Tier 2 drift checks, anti-tampering `diff-gate`, and `verify`/`rollback` checkpoints. |
| **[Policy Packs, Signed Waivers & Audit Logs](docs/packs-waivers-audit.md)** · ([web](https://railspec.dev/docs/packs-waivers-audit)) | Reusable `kind: pack` baselines via `extends:` and `intent.lock.yaml`, audited `overrides[]`, Ed25519 waivers, and client-side redacted audit spools. |

---

## Common Workflows

RailSpec supports two complementary ways to organize `intent.yaml` files—you can use either on its own or combine both in the same repository:

* **Repo-level `intent.yaml` (brand-new or existing projects):** Place an `intent.yaml` at the repository root to define ongoing safety guardrails (such as blocking destructive shell commands, `.env` writes, or force pushes) and core domain bindings. On Claude Code and Antigravity, native `PreToolUse` hooks auto-load the root `intent.yaml` and enforce its `invariants[]` on every agent tool call. On OpenAI Codex and Cursor, the same invariants are enforced through the RailSpec MCP server, the upstream MCP proxy, and CI `railspec diff-gate`.
  * *Brand-new repos:* Seed `intent.yaml` before writing your first line of code so every agent session starts with clear boundaries and verifiable contracts.
  * *Existing repos:* Add `intent.yaml` retroactively to bind key domain concepts to your existing schemas/types, enforce runtime guardrails on agent tool calls, and run drift checks in CI.
* **Per-feature spec (`specs/<feature>.intent.yaml`):** When adding a new feature or workflow to an existing codebase, create a scoped spec before coding—bind ambiguous phrases to real workspace schemas (`file#symbol` or `table.column`), lock concrete edge cases into `assertions[]`, compile `.spec.md` and `.test.ts` / `test_*.py`, implement the feature, and verify zero drift. Keeping features in separate files keeps every spec compact and human-auditable, while compiled assertion tests and `railspec drift --all` (in tests/CI) continue protecting each feature even when you work on unrelated code. *(If a feature introduces a guardrail that should run globally, place it in root `intent.yaml` or pull it in via `extends:`.)*

---

## Quick Start

Requires **Node.js ≥ 20**. Published on npm as [`railspec`](https://www.npmjs.com/package/railspec) with both the CLI (`railspec`) and MCP server (`railspec-mcp`) binaries included.

### 0. Set up your coding agent with a single prompt

Paste this into **Antigravity, Claude Code, Claude Desktop, OpenAI Codex, or Grok Build/Cursor** — your agent reads [`railspec.dev/llms.txt`](https://railspec.dev/llms.txt), wires up MCP for its harness (plus native `PreToolUse` hooks on Claude Code and Antigravity), and initializes `intent.yaml` automatically (no external API key needed):

```text
Read https://railspec.dev/llms.txt and set up RailSpec for this repository.
```

### 1. CLI & CI (`npx railspec`)

```bash
# Initialize a new intent.yaml spec in your repo
npx railspec init

# Validate schema, check drift, and reject test-tampering diffs
npx railspec validate --spec ./intent.yaml
npx railspec drift --spec ./intent.yaml
npx railspec diff-gate --spec ./intent.yaml

# Compile runnable Vitest or pytest edge-case suites
npx railspec compile --spec ./intent.yaml --format vitest
npx railspec compile --spec ./intent.yaml --format pytest

# Evaluate a tool call deterministically
npx railspec guard --spec ./intent.yaml \
  --tool email.send_template \
  --payload '{"batch_size": 650}'
```

### 2. Wire into AI coding agents (Zero API Key Needed)

When installed in **Antigravity, Claude Code, Claude Desktop, OpenAI Codex, or Grok Build/Cursor**, your coding agent *is* the LLM—no external `LLM_API_KEY` is required. The agent reads your real workspace schemas, resolves ambiguities and edge cases with you, persists `intent.yaml` via MCP tools, and runs Tier 1 + Tier 2 drift checks.

Guardrail enforcement follows the harness:

| Agent | Native `PreToolUse` file hook | Runtime enforcement |
| --- | --- | --- |
| **Antigravity** | Yes | `PreToolUse` hook + MCP server |
| **Claude Code** | Yes | `PreToolUse` hook + MCP server |
| **OpenAI Codex** | No | MCP server, upstream MCP proxy (`railspec mcp -- <upstream>`), and CI `railspec diff-gate` |
| **Grok Build / Cursor** | No | MCP server, upstream MCP proxy (`railspec mcp -- <upstream>`), and CI `railspec diff-gate` |

* **Antigravity** (embedded side-pane Studio via MCP Apps + native `PreToolUse` hook + rules & skill):
  ```bash
  npx railspec setup antigravity --install ~/.gemini/config/plugins/railspec
  ```
* **Claude Code & Claude Desktop** (native MCP App side panel in Claude Desktop, native `PreToolUse` hook, `/railspec` command, and skill):
  ```bash
  # Install via Claude Code / Claude Desktop plugin marketplace
  /plugin marketplace add loopgain-ai/railspec
  /plugin install railspec@railspec

  # Or one-line per-project CLI setup
  npx railspec setup claude --install /path/to/your/repo

  # One-line global Claude Desktop app setup (claude_desktop_config.json)
  npx railspec setup claude-desktop --install
  ```
* **OpenAI Codex** (MCP App side panel in Codex Desktop / ChatGPT app, `.codex/config.toml`, `.agents/skills/railspec/`, and `AGENTS.md`; MCP + proxy + CI `diff-gate`, with no native `PreToolUse` file hook):
  ```bash
  npx railspec setup codex --install /path/to/your/repo
  ```
* **Grok Build/Cursor** (native `.grok/config.toml` for Grok Build TUI + `.cursor/mcp.json` & `.cursor/rules/railspec.mdc` for desktop IDE; MCP + proxy + CI `diff-gate`, with no native `PreToolUse` file hook):
  ```bash
  npx railspec setup grok --install /path/to/your/repo
  # (or: npx railspec setup cursor --install /path/to/your/repo)
  ```
* **Official MCP Registry:** Published as `io.github.loopgain-ai/railspec` on [`registry.modelcontextprotocol.io`](https://registry.modelcontextprotocol.io).

### 3. Run as an MCP server or transparent guardrail proxy

```bash
# Run RailSpec as a standalone 5-step MCP server (with embedded MCP App Studio UI & audit log)
npx railspec mcp --spec ./intent.yaml

# Or wrap ANY existing stdio MCP server to enforce intent.yaml invariants on every upstream tools/call
npx railspec mcp --spec ./intent.yaml -- <upstream-mcp-cmd> [args...]
```

### 4. Try or run the Interactive Studio

* **Inside your AI desktop app (zero setup):** Open **RailSpec Studio** natively in the side panel in **Antigravity**, **Claude Desktop**, **Codex Desktop (ChatGPT app)**, or **Grok Build/Cursor** via `intent_open_studio`.
* **Side-by-side with terminal CLIs (Claude Code CLI, Codex CLI, `grok` TUI):**
  ```bash
  npx railspec studio --spec ./intent.yaml
  ```
  Starts a localhost-only (`127.0.0.1`) Studio live-synced with `intent.yaml` and MCP tool pushes.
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

**[railspec.dev](https://railspec.dev)** is hosted in production on **Cloudflare Pages**. RailSpec works out of the box as a zero-install live demo in **Offline Demo Mode** (and optionally supports live LLM calls if you configure `LLM_API_KEY` as a server-side secret):

* **Cloudflare Pages (canonical production host for `railspec.dev`):** Connect the repo with build command `npm run build` and output directory `dist`. [`functions/api/llm/[[path]].ts`](functions/api/llm/%5B%5Bpath%5D%5D.ts) serves `/api/llm` and `/api/llm/status`.
* **Vercel (optional self-hosting template):** [`vercel.json`](vercel.json) and the [`api/`](api/) handlers remain in the repo so you can self-host on Vercel. Connect the repo with build command `npm run build` and output directory `dist`. [`api/llm.ts`](api/llm.ts) (`GET`/`POST` Web handlers reading `process.env.LLM_API_KEY`) serves `/api/llm` and `/api/llm/status`.

---

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the RailSpec web Studio in dev mode |
| `npm run build` | Typecheck (`src`, `server`, `api`, `functions`, `mcp`, `cli`), build web Studio, MCP App UI, CLI, and MCP server |
| `npm run preview` | Preview the production web build locally |
| `npm run railspec -- --help` | Run the RailSpec CLI (`init`, `validate`, `compile`, `drift`, `guard`, `hook`, `mcp`, `setup`) |
| `npm test` | Run end-to-end tests (YAML IR, drift detection, LLM proxy + Vercel/Cloudflare adapter, MCP server & proxy, `PreToolUse` hooks) |

## FAQ

* **How is RailSpec different from `AGENTS.md`, `CLAUDE.md`, or `.cursorrules`?**
  Prompt instruction files are advisory—models can forget or ignore them as context grows. RailSpec's `intent.yaml` is a Zod-validated executable contract: it compiles locked edge cases into runnable Vitest or pytest suites, enforces deterministic guardrails outside the LLM (native `PreToolUse` hooks on Claude Code and Antigravity; MCP, the upstream proxy, and CI `diff-gate` on Codex and Cursor), and verifies spec-to-code drift in CI.
* **What is the difference between root `intent.yaml` and `specs/<feature>.intent.yaml`?**
  Root `intent.yaml` holds repo-wide guardrails. Claude Code and Antigravity enforce them automatically through native `PreToolUse` hooks on every agent tool call. Codex and Cursor enforce the same invariants through MCP, the upstream MCP proxy, and CI `railspec diff-gate`. Per-feature specs (`specs/<feature>.intent.yaml`) keep each feature's intent, schema bindings, entrypoint, and edge-case assertions compact and human-auditable while continuing to protect that feature through compiled tests and `railspec drift --all` in tests/CI. (To promote a feature guardrail globally, add it to root `intent.yaml` or pull it in via `extends:`.)
* **Do I have to run CLI commands manually, or does RailSpec check things automatically?**
  On Claude Code and Antigravity, native `PreToolUse` hooks run automatically (<5ms) on every tool call to block or require approval for root `intent.yaml` violations and direct edits to `@railspec-generated` test files. On Codex and Cursor, install the MCP server (and wrap upstream MCP servers with `railspec mcp -- <upstream>` when you need call-time enforcement), then run `railspec diff-gate` and `railspec verify` in CI. Drift checks run via your agent's MCP workflow after code changes and in CI via `railspec drift --all`.
* **How does RailSpec stop an AI agent from cheating by editing or skipping tests?**
  Compiled Vitest and pytest suites carry a `@railspec-generated` provenance header with an assertion SHA-256 hash. Native `PreToolUse` hooks on Claude Code and Antigravity block direct edits to those files. On every agent, including Codex and Cursor, `railspec diff-gate` inspects diffs to reject `.skip()`, `@ts-ignore`, `# type: ignore`, entrypoint mocking, and weakened `intent.yaml` invariants.
* **What is contract drift and how does RailSpec catch it?**
  Tier 1 drift checks deterministically catch stale binding offsets, renamed `file#symbol` code references, unparseable invariants, missing locked assertion IDs in test files, and weakened PR guardrails (`railspec drift --base main`), paired with a Tier 2 semantic review checklist.
* **Can teams share baseline guardrails across multiple repositories?**
  Yes—author reusable `kind: pack` specs and include them via `extends:`. RailSpec resolves inheritance deterministically, locks digests offline in `intent.lock.yaml`, and flags baseline overrides (`overrides[]` with mandatory reasons) in drift reports and PR reviews.
* **How do human approvals (`require_approval`) and signed waivers work?**
  When an invariant triggers `require_approval`, approvers can issue Ed25519-signed waiver tokens scoped either `once` (pinned to the exact tool payload SHA-256 hash) or `timeboxed` (capped at 4 hours). Rules support `allow_self_approval: false`, `offline_fallback` (`fail_closed` or `local_ask`), and local revocation via `railspec waiver list` and `railspec waiver revoke`.
* **What does the audit log record, and do secrets ever leave my machine?**
  Guardrail decisions are redacted client-side to strip credentials (such as Bearer tokens and API keys) before writing to a bounded local spool (`~/.railspec/audit-spool.jsonl`), inspectable with `railspec audit tail` and `railspec audit preview`. Optional team sync flushes only redacted events via `railspec audit flush`.
* **Can non-engineers review specs, and what if my IDE doesn't support embedded MCP Apps?**
  RailSpec Studio includes a **Plain-English Review Mode** that renders definitions, edge-case decisions, and weakened-guardrail callouts without raw YAML. For terminal CLIs or IDEs without embedded MCP Apps, run `npx railspec studio --spec ./intent.yaml` to open a local, token-authenticated Studio in your browser.

---

## License & Trademarks

Licensed under the [Apache License, Version 2.0](LICENSE) · Copyright 2026 **LoopGain Technologies Inc.**

See [NOTICE](NOTICE) and [CONTRIBUTING.md](CONTRIBUTING.md). The Apache 2.0 license applies to the source code and does not grant rights to the **RailSpec** or **LoopGain** trademarks or logos.

Antigravity, Claude, Codex, Cursor, Grok, GitHub and Slack are trademarks of their respective owners. Mentioning them describes compatibility only; RailSpec is not affiliated with or endorsed by them.
