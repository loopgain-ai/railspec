# RailSpec — Claude Code Integration

This repository ships as a ready-to-use **Claude Code plugin** (`.claude-plugin/plugin.json`) with:
- Full 5-step MCP server (`.mcp.json`) — no external `LLM_API_KEY` required
- Deterministic `PreToolUse` guardrail hook (`integrations/claude-code/hooks/hooks.json`)
- `/railspec` slash command (`integrations/claude-code/commands/railspec.md`)
- Portable `railspec` skill (`.agents/skills/railspec/SKILL.md`)

## Option A: Install via Claude Code Plugin Marketplace
```bash
/plugin marketplace add loopgain-ai/railspec
/plugin install railspec@railspec
```

## Option B: Register MCP + Project Hook via CLI
```bash
npx railspec setup claude --install /path/to/your/project
```
(`setup claude --install` writes `.mcp.json`, `.claude/settings.json` with the
`PreToolUse` hook, `/railspec`, and `.claude/skills/railspec/`.)

## RailSpec Studio UI in Claude Desktop vs. Claude Code CLI
- **Claude Desktop (Native MCP Apps):** Run
  `npx railspec setup claude-desktop --install` and restart Claude Desktop.
  Calling `intent_open_studio` renders the interactive **RailSpec Studio**
  natively inside Claude Desktop via `io.modelcontextprotocol/ui`.
- **Claude Code CLI (Side-by-side Live Companion):** Claude Code CLI is a
  terminal interface and does not render HTML MCP Apps natively. Run:
  ```bash
  npx railspec studio --spec ./intent.yaml
  ```
  in a second terminal/pane (or open the printed `127.0.0.1` URL in VS Code /
  Cursor Simple Browser) to get the exact same live-synced RailSpec Studio while
  Claude Code calls `intent_open_studio` and other MCP tools.
