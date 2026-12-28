# RailSpec — OpenAI Codex Integration

OpenAI Codex natively discovers both `.agents/skills/railspec/SKILL.md`
and `AGENTS.md`, and connects to stdio MCP servers via `config.toml` (no
external `LLM_API_KEY` required).

`railspec setup codex` also installs a native `PreToolUse` hook in
`.codex/hooks.json`. The hook runs `railspec hook --format codex` before
`apply_patch` and `Bash`, evaluates every touched path against `intent.yaml`,
and denies violations with
`hookSpecificOutput.permissionDecision: "deny"`. The upstream MCP proxy
(`railspec mcp -- <upstream>`) and CI `railspec diff-gate` remain
complementary enforcement layers.

## Setup
1. Install into a repo in one command (writes `.codex/config.toml` with
   `npx -y railspec mcp`, `.codex/hooks.json`, and copies
   `.agents/skills/railspec/`):
   ```bash
   npx railspec setup codex --install /path/to/your/repo
   ```
   Or add the `[mcp_servers.railspec]` block from `integrations/codex/config.toml`
   to `~/.codex/config.toml` and copy `integrations/codex/hooks.json` to
   `.codex/hooks.json`.
2. **Trust the repo-local hook once:** Codex skips untrusted project hooks.
   In Codex CLI, run `/hooks`, review the RailSpec `PreToolUse` hook, and
   trust it. Codex records trust against the hook hash, so re-trust after
   the hook command changes.
3. **RailSpec Studio UI in Codex:**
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
4. Enforce guardrails through the local hook, MCP, and CI:
   - The installed `PreToolUse` hook parses `*** Update File:`,
     `*** Add File:`, `*** Delete File:`, and `*** Move to:` headers from
     `apply_patch` payloads and checks `Bash` commands before they run.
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
