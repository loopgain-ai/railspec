# RailSpec — Cursor Integration

Cursor does not expose a native `PreToolUse` file hook. `railspec setup cursor`
installs the RailSpec MCP server and `.mdc` rule. Runtime guardrails then run
through MCP tools, the upstream MCP proxy (`railspec mcp -- <upstream>`), and CI
`railspec diff-gate` / `railspec verify`. Claude Code and Antigravity are the
harnesses that install native `PreToolUse` hooks.

## Setup
Install the MCP config (`npx -y railspec mcp`) and `.mdc` rule into any Cursor
workspace:

```bash
npx railspec setup cursor --install /path/to/your/repo
```

This writes `.cursor/mcp.json` and copies `integrations/cursor/rules/railspec.mdc`
to `.cursor/rules/railspec.mdc`. No external `LLM_API_KEY` is needed inside Cursor.

## Guardrails in Cursor
- Call `guardrail_evaluate_tool_call` (or `npx railspec guard`) before risky
  tool use so `intent.yaml` invariants are checked deterministically.
- Wrap other stdio MCP servers with the transparent proxy when you need
  call-time enforcement on upstream `tools/call`:
  ```bash
  npx railspec mcp --spec ./intent.yaml -- <upstream-mcp-cmd> [args...]
  ```
- In CI, run `npx railspec diff-gate --base origin/main` and
  `npx railspec verify` to reject `@railspec-generated` test edits, `.skip()`,
  `@ts-ignore`, entrypoint mocking, and weakened invariants.

## RailSpec Studio UI in Cursor
- **Cursor 2.6+ (Native MCP Apps):** Calling `intent_open_studio` renders the
  interactive **RailSpec Studio** directly inside Cursor's chat stream (click
  **Expand** in the Studio header to toggle fullscreen).
- **Side-by-side IDE panel (optional):** Run `npx railspec studio` and open the
  printed `http://127.0.0.1:<port>` URL in Cursor's **Simple Browser** side
  split for a persistent live-synced side panel.
