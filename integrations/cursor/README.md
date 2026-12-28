# RailSpec — Cursor Integration

`railspec setup cursor` installs the RailSpec MCP server, `.mdc` rule, and a
native `preToolUse` hook in `.cursor/hooks.json`. The hook runs
`railspec hook --format cursor` with `"failClosed": true` before `Shell`,
`Write`, `Edit`, `MultiEdit`, `StrReplace`, and `Delete`. Deny verdicts return
Cursor's `permission: "deny"` payload and exit code `2`. The upstream MCP
proxy (`railspec mcp -- <upstream>`) and CI `railspec diff-gate` remain
complementary enforcement layers.

## Setup
Install the MCP config (`npx -y railspec mcp`), `.mdc` rule, and
`preToolUse` hook into any Cursor workspace:

```bash
npx railspec setup cursor --install /path/to/your/repo
```

This writes `.cursor/mcp.json`, copies `integrations/cursor/rules/railspec.mdc`
to `.cursor/rules/railspec.mdc`, and merges the RailSpec hook into
`.cursor/hooks.json` without removing unrelated hooks. No external
`LLM_API_KEY` is needed inside Cursor. Project hooks run in trusted
workspaces.

## Guardrails in Cursor
- The local `preToolUse` hook evaluates `intent.yaml` invariants before file
  writes, edits, deletes, and shell commands. Cursor `preToolUse` does not
  enforce `ask`, so `require_approval` fails closed as deny.
- Call `guardrail_evaluate_tool_call` (or `npx railspec guard`) when you want
  an explicit MCP dry-run.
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
