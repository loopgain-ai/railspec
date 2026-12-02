# RailSpec — Cursor Integration

## Setup
Install the MCP config (with absolute local paths) and `.mdc` rule into any
Cursor workspace:

```bash
npm run railspec -- setup cursor --install /path/to/your/repo
```

This writes `.cursor/mcp.json` pointing to your built `dist-mcp/guardrail-server.mjs`
and copies `integrations/cursor/rules/railspec.mdc` to `.cursor/rules/railspec.mdc`.
No external `LLM_API_KEY` is needed inside Cursor.
