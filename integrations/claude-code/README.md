# RailSpec — Claude Code Integration

This repository ships as a ready-to-use **Claude Code plugin** (`.claude-plugin/plugin.json`) with:
- Full 5-step MCP server (`.mcp.json`) — no external `LLM_API_KEY` required
- Deterministic `PreToolUse` guardrail hook (`integrations/claude-code/hooks/hooks.json`)
- `/railspec` slash command (`integrations/claude-code/commands/railspec.md`)
- Portable `railspec` skill (`.agents/skills/railspec/SKILL.md`)

## Option A: Load as a Claude Code Plugin
Build first (`npm run build`), then load this repo as a plugin directory:
```bash
claude --plugin-dir /path/to/railspec
```

## Option B: Register MCP + Project Hook Manually
```bash
claude mcp add railspec -- node /path/to/railspec/dist-mcp/guardrail-server.mjs --spec ./intent.yaml
npm run railspec -- setup claude --install /path/to/your/project
```
(`setup claude --install` writes absolute paths to your local built CLI into `.claude/settings.json` and copies `.claude/skills/railspec/`.)
