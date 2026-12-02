# RailSpec — Antigravity Plugin

Bundles the full 5-step **RailSpec** MCP server, embedded **MCP App UI**
(side-pane + sidebar RailSpec Studio, Spatial Canvas & Drift view),
deterministic `PreToolUse` guardrail hook, rules, and skill into one Antigravity
plugin. No external `LLM_API_KEY` is required.

## Install
First build the repository (`npm run build`), which populates `bin/` inside this
plugin directory, then install globally or per-workspace:

```bash
# Global install (available in all workspaces)
npm run railspec -- setup antigravity --install ~/.gemini/config/plugins/railspec

# Or workspace-only install
npm run railspec -- setup antigravity --install /path/to/your/repo/.agents/plugins/railspec
```

Antigravity discovers the plugin automatically (no restart required). Open
**RailSpec Studio** from the side pane `+` menu, the left sidebar, or by asking
the agent to *"open RailSpec Studio"*.
