# RailSpec — OpenAI Codex Integration

OpenAI Codex natively discovers both `.agents/skills/railspec/SKILL.md`
and `AGENTS.md`, and connects to stdio MCP servers via `config.toml` (no
external `LLM_API_KEY` required).

Codex does not expose a native `PreToolUse` file hook. `railspec setup codex`
installs the RailSpec MCP server and skill. Runtime guardrails then run through
MCP tools, the upstream MCP proxy (`railspec mcp -- <upstream>`), and CI
`railspec diff-gate` / `railspec verify`. Claude Code and Antigravity are the
harnesses that install native `PreToolUse` hooks.

## Setup
1. Install into a repo in one command (writes `.codex/config.toml` with
   `npx -y railspec mcp` and copies `.agents/skills/railspec/`):
   ```bash
   npx railspec setup codex --install /path/to/your/repo
   ```
   Or add the `[mcp_servers.railspec]` block from `integrations/codex/config.toml`
   to `~/.codex/config.toml`.
2. **RailSpec Studio UI in Codex:**
   - **Codex Desktop (ChatGPT app):** Calling `intent_open_studio` renders the
     interactive **RailSpec Studio** natively in the side panel (with **Compact**
     toggle and live sync).
   - **Codex CLI (terminal-only):** Run:
     ```bash
     npx railspec studio --spec ./intent.yaml
     ```
     to open the live-synced **RailSpec Studio** side-by-side in your browser
     (changes from MCP calls sync automatically, and Studio edits auto-save back
     to `intent.yaml`).
3. Enforce guardrails through MCP and CI:
   - Evaluate a tool call with the MCP tool `guardrail_evaluate_tool_call`, or
     from the shell:
     ```bash
     npx railspec guard --spec ./intent.yaml --tool <tool_name> --payload '<json>'
     npx railspec drift --spec ./intent.yaml
     npx railspec diff-gate --spec ./intent.yaml
     ```
   - Wrap any downstream MCP server in transparent proxy mode so every upstream
     `tools/call` is checked against `intent.yaml` before it executes:
     ```toml
     [mcp_servers.guarded_db]
     command = "npx"
     args = [
       "-y", "railspec", "mcp",
       "--spec", "./intent.yaml",
       "--", "npx", "-y", "@modelcontextprotocol/server-postgres"
     ]
     ```
   - In CI, run `npx railspec diff-gate --base origin/main` and
     `npx railspec verify` to reject test tampering and weakened invariants.
