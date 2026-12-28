# RailSpec (`intent.yaml` · IR v0.1)

## Core Thesis
English is too ambiguous and code is too brittle. **RailSpec** (Executable Intent) lives in the gap between the two: instead of writing instructions (code) or wishes (English), users define **goals, typed bindings, edge-case assertions, and hard runtime invariants** backed by a single shared Intermediate Representation (`intent.yaml`), verified continuously for drift.

## Architecture: 5-Phase Rollout + Continuous Drift Verification on One Shared IR

| Phase | Standalone Tool | Core Pain Solved | Shared IR Block |
| --- | --- | --- | --- |
| 1 | Typed NL Linter | Prompts and specs are too vague | `intent` + `bindings[]` |
| 2 | Counterexample Engine | Edge cases only show up in production | `assertions[]` |
| 3 | Invariant Guardrail Runtime | Agents can't be trusted with real actions | `invariants[]` |
| 4 | Bidirectional Spatial Canvas | Complex workflows are unreadable as text | `layout.nodes[]` |
| 5 | RailSpec Studio + Drift Engine | Switching tools & silent spec-to-code drift | Unified Studio, Compilers (`intent.yaml`, `.spec.md`, `.test.ts`) & `railspec drift` |

### Architectural Invariant
Never let Phase 1 depend on Phase 4's UI, and never let Phase 3's runtime depend on Phase 1's editor. Keep the `IntentGraph` IR (`src/ir/schema.ts`) simple, diffable, Zod-validated, and open so each tool can run standalone, via CLI/MCP/hooks, or inside the unified studio.

## Project Structure

```plaintext
README.md                          # Project overview, quick start & deploy guide
LICENSE                            # Apache 2.0 license (LoopGain Technologies Inc.)
NOTICE                             # Apache 2.0 attribution notice
CONTRIBUTING.md                    # Contribution guide, CLA & trademark notice
AGENTS.md                          # Cross-agent workspace instructions
vite.config.ts                     # Web Studio Vite config + /api/llm dev middleware
vite.mcp-app.config.ts             # Single-file MCP App HTML bundle config
scripts/
└── build-mcp.mjs                  # Bundles MCP server, CLI & stages Antigravity plugin bin/
src/
├── index.css                      # Tailwind CSS v4 + MCP App host theme tokens
├── main.tsx                       # React entrypoint
├── vite-env.d.ts                  # Vite client type declarations
├── App.tsx                        # Unified RailSpec Studio (browser + embedded MCP App)
├── ir/
│   ├── schema.ts                  # Shared IntentGraph IR (Zod v4 schemas + types)
│   └── io.ts                      # intent.yaml parse/serialize, download & localStorage autosave
├── mcp/
│   └── useMcpAppBridge.ts         # @modelcontextprotocol/ext-apps host bridge (zero-API-key delegation)
├── engine/
│   ├── linter.ts                  # Phase 1 Ambiguity Linter (/api/llm proxy + offline demo)
│   ├── counterexamples.ts         # Phase 2 Edge-Case Engine (/api/llm proxy + offline demo)
│   ├── compiler.ts                # YAML IR, Agent Markdown (w/ schema_context) & Vitest exporters
│   └── drift.ts                   # Tier 1 deterministic drift detection & structural auto-fix
├── runtime/
│   └── guardrail.ts               # Phase 3 Deterministic Guardrail SDK (no eval)
└── components/
    ├── CounterexamplePanel.tsx    # Phase 2 UI (with host-agent delegation in MCP App mode)
    ├── GuardrailPanel.tsx         # Phase 3 UI + Tool-Call Simulator
    ├── SpatialCanvas.tsx          # Phase 4 Bidirectional Node Canvas (with drift highlights)
    └── DriftPanel.tsx             # Phase 5 Contract Drift Verification UI
server/
├── llm-proxy.ts                   # Server-side LLM proxy handler (keeps LLM_API_KEY off browser)
└── llm-fetch.ts                   # Fetch adapter used by Cloudflare Pages Functions
functions/
└── api/llm/[[path]].ts            # Cloudflare Pages Functions catch-all adapter
mcp/
└── guardrail-server.ts            # Unified 5-step MCP server (`railspec-mcp`), MCP App UI & upstream proxy
cli/
└── intent-cli.ts                  # Universal CLI (`railspec init|validate|compile|drift|guard|hook|mcp|setup`)
.agents/skills/railspec/           # Portable Agent Skill (Antigravity, Codex, Claude Code, Cursor)
.claude-plugin/plugin.json         # Claude Code plugin manifest
.mcp.json                          # Claude Code MCP server declaration
integrations/
├── antigravity/                   # Antigravity plugin (MCP App UI, PreToolUse hook, rules, skill)
├── claude-code/                   # Claude Code PreToolUse hook, /railspec command & settings template
├── codex/                         # OpenAI Codex config.toml & usage guide
└── cursor/                        # Cursor mcp.json & railspec.mdc rule
examples/
└── trial-expiry-notifier.intent.yaml
tests/
├── studio.test.mjs                # End-to-end verification suite
└── mock-upstream-mcp.mjs          # Mock upstream stdio MCP server for proxy tests
```

## AI Ecosystem Integrations (No External `LLM_API_KEY` Needed)
Inside Antigravity, Claude Code, Codex, and Cursor, the host coding agent supplies the LLM directly via MCP tools—no external API key is needed. Build all artifacts with `npm run build`:

- **Antigravity Plugin** (embedded side-pane/sidebar RailSpec Studio via MCP Apps + `PreToolUse` guardrail hook + rules + skill):
  ```bash
  npm run railspec -- setup antigravity --install ~/.gemini/config/plugins/railspec
  ```
- **Claude Code Plugin / Hooks** (`.claude-plugin/plugin.json`, `.mcp.json`, `/railspec` command, `PreToolUse` hook):
  ```bash
  claude --plugin-dir /path/to/railspec
  # Or per-repo hook + skill install:
  npm run railspec -- setup claude --install /path/to/your/repo
  ```
- **OpenAI Codex** (`.agents/skills/railspec/`, `AGENTS.md`, `integrations/codex/config.toml`, `.codex/hooks.json` `PreToolUse` hook; trust once with `/hooks`):
  ```bash
  npm run railspec -- setup codex --install /path/to/your/repo
  ```
- **Cursor** (`.cursor/mcp.json`, `.cursor/hooks.json` `preToolUse` hook, `.cursor/rules/railspec.mdc`):
  ```bash
  npm run railspec -- setup cursor --install /path/to/your/repo
  ```

## Running Locally
- `npm run dev` — boots immediately in **Offline Demo Mode** with `localStorage` autosave, live drift detection, and `intent.yaml` import/export.
- **Optional Standalone Web Live LLM Mode:** Copy `.env.example` to `.env` and set `LLM_API_KEY` (stays strictly server-side behind `/api/llm`; not needed when using RailSpec inside AI coding agents).
- `npm test` — runs end-to-end tests across YAML I/O, structural drift detection & auto-fix, server-side LLM proxy + Cloudflare Pages adapters, full-phase MCP server + MCP App resource, upstream MCP proxy, and Antigravity/Claude Code/Cursor/Codex `PreToolUse` hooks.

## Releases & Subscriber Updates
- **Version sync across every release (`vX.Y.Z`):** Always bump `package.json`, `package-lock.json`, `server.json` (keeping `description` <= 100 chars), `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `integrations/claude-code/.claude-plugin/plugin.json`, `.cursor-plugin/plugin.json`, and `mcp/guardrail-server.ts` (`SERVER_INFO.version`) together; push + tag `vX.Y.Z`, trigger `release.yml` (publishes to npm + Official MCP Registry via GitHub OIDC), and run `npm run sync:antigravity`.
- Whenever cutting a new RailSpec release (`vX.Y.Z`) or shipping a notable update, **always ask the user** whether it should be sent as an update email to the `RailSpec` Resend segment (never send automatically).
- Use the shared RailSpec email layout in `server/subscribe-email.ts` (`buildReleaseUpdateEmail`) and `scripts/send-release-email.mjs` (`--preview`, `--test <email>`, `--draft`, or `--send`) so release emails match the dark RailSpec design and send from `RailSpec <updates@railspec.dev>`.
