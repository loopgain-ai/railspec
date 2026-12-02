# RailSpec — OpenAI Codex Integration

OpenAI Codex natively discovers both `.agents/skills/railspec/SKILL.md`
and `AGENTS.md`, and connects to stdio MCP servers via `config.toml` (no
external `LLM_API_KEY` required).

## Setup
1. Build the MCP server and CLI:
   ```bash
   npm run build
   ```
2. Add the `[mcp_servers.railspec]` block from
   `integrations/codex/config.toml` to `~/.codex/config.toml` (or run
   `npm run railspec -- setup codex` for the exact absolute path on your machine).
3. Copy `.agents/skills/railspec/` and `AGENTS.md` into any target repo
   so Codex automatically runs the 5-step contract & drift workflow.
4. Enforce guardrails and check drift in shell scripts or CI with:
   ```bash
   npm run railspec -- guard --spec ./intent.yaml --tool <tool_name> --payload '<json>'
   npm run railspec -- drift --spec ./intent.yaml
   ```
   Or wrap any downstream MCP server in transparent proxy mode:
   ```toml
   [mcp_servers.guarded_db]
   command = "node"
   args = [
     "/path/to/railspec/dist-mcp/guardrail-server.mjs",
     "--spec", "./intent.yaml",
     "--", "npx", "-y", "@modelcontextprotocol/server-postgres"
   ]
   ```
