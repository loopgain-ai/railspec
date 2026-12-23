# RailSpec — Cursor Integration

## Setup
Install the MCP config (`npx -y railspec mcp`) and `.mdc` rule into any Cursor
workspace:

```bash
npx railspec setup cursor --install /path/to/your/repo
```

This writes `.cursor/mcp.json` and copies `integrations/cursor/rules/railspec.mdc`
to `.cursor/rules/railspec.mdc`. No external `LLM_API_KEY` is needed inside Cursor.

## RailSpec Studio UI in Cursor
- **Cursor 2.6+ (Native MCP Apps):** Calling `intent_open_studio` renders the
  interactive **RailSpec Studio** directly inside Cursor's chat stream (click
  **Expand** in the Studio header to toggle fullscreen).
- **Side-by-side IDE panel (optional):** Run `npx railspec studio` and open the
  printed `http://127.0.0.1:<port>` URL in Cursor's **Simple Browser** side
  split for a persistent live-synced side panel.
