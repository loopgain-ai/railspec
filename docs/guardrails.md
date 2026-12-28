# Deterministic Guardrail Runtime

RailSpec's Phase 3 engine (`src/runtime/guardrail.ts`) evaluates `invariants[]` against incoming tool calls in **pure deterministic TypeScript** — with zero `eval`, zero LLM calls, prototype-pollution protection (`__proto__`, `constructor`, `prototype` are rejected), and sub-5ms latency.

## Rule Syntax

Every `rule` (and optional `when` precondition) follows the grammar:

```text
<field> <operator> <literal>
```

* **`<field>`:** Top-level key or dot-path into the tool payload (e.g., `batch_size`, `user.role`, `command`, `path`), or the special key `tool` (the invoked tool name).
* **`<literal>`:** Number (`500`, `25000`, `-1`), boolean (`true`, `false`), or quoted/unquoted string (`'prod'`, `"git push --force"`).

### Supported Operators (16 Total)

| Category | Operators | Behavior |
| --- | --- | --- |
| **Numeric** | `<=`, `>=`, `<`, `>` | Strict finite number comparison (accepts numeric strings like `"500"`, rejects `NaN`/`Infinity`). |
| **Equality** | `==`, `!=` | Exact typed equality (numbers, booleans, strings). |
| **Substring** | `contains`, `!contains` | Case-sensitive substring match on string fields. |
| **Prefix / Suffix** | `startsWith`, `!startsWith`, `endsWith`, `!endsWith` | Prefix/suffix matching (ideal for file paths like `path !endsWith '.env'`). |
| **Token-Aware Shell** | `invokes`, `!invokes` | Parses shell chains (`&&`, `\|\|`, `;`, `\|`, newlines), strips wrappers (`sudo`, `env`, `nohup`, `time`, `command`, `exec`), and matches actual command invocations — ignoring quoted strings in `echo`, `grep`, or commit messages. |
| **Bounded Regex** | `matches`, `!matches` | Safe regular expression matching with ReDoS protection (rejects nested quantifiers). |

### Why `!invokes` Beats `!contains` for Shell Commands

A naive rule like `command !contains 'git push --force'` causes false positives whenever an agent runs `grep "git push --force" README.md` or writes a commit message mentioning `--force`.

With `!invokes`:
```yaml
- id: "no-force-push"
  rule: "command !invokes 'git push --force'"
  tools: ["shell"]
  on_violation: "block_call"
```
* `git push --force origin main` → **BLOCKED**
* `sudo git push --force` → **BLOCKED**
* `npm test && git push --force` → **BLOCKED**
* `grep "git push --force" docs/guardrails.md` → **ALLOWED**
* `git commit -m "Document git push --force guardrail"` → **ALLOWED**

---

## Portable Tool Scopes (`tools[]`)

Different AI coding agents name built-in tools differently (`run_command`, `Bash`, `exec_command`, `write_file`, `Edit`, `apply_patch`). RailSpec normalizes tool names into **canonical tool groups** so one `intent.yaml` works across Antigravity, Claude Code, Codex, Grok Build, and Cursor:

| Canonical Group | Normalized Tool Aliases |
| --- | --- |
| `shell` | `shell`, `run_command`, `bash`, `exec_command`, `terminal` |
| `file_write` | `file_write`, `write_file`, `edit_file`, `write`, `edit`, `multiedit`, `notebookedit`, `apply_patch`, `create_file` |
| `file_read` | `file_read`, `read_file`, `read`, `view_file` |

You can also scope an invariant to exact custom MCP tool names (e.g., `tools: ["email.send_template", "stripe.create_refund"]`). If `tools` is omitted, the invariant evaluates against all tool calls that contain the referenced field (or all calls when `required: true`).

---

## Conditional Rules (`when`) & Fail-Closed (`required`)

* **`when`:** Evaluate `rule` only when the precondition holds. For example:
  ```yaml
  - id: "prod-refund-cap"
    when: "env == 'prod'"
    rule: "amount_cents <= 25000"
    on_violation: "require_approval"
  ```
* **`required: true`:** By default, if a payload omits the field referenced in `rule`, the rule does not trigger. Setting `required: true` forces missing fields to fail closed so an agent cannot bypass a cap by omitting `batch_size`.

---

## Violation Actions & Severity

When multiple invariants fail on the same tool call, RailSpec returns **all** violations and applies the highest-severity action:

| Action | Severity | Effect in Hooks / MCP Proxy |
| --- | --- | --- |
| `block_call` | 1 | Deterministically denies the tool call and returns the violated invariant ID and reason. |
| `require_approval` | 2 | Prompts for human approval (`force_ask`) or verifies a valid Ed25519-signed waiver token. |
| `halt_and_alert` | 3 | Hard-stops the tool call and emits a high-severity alert to the audit log. |

---

## Enforcement Modes

RailSpec enforces `invariants[]` in complementary ways. Native `PreToolUse` file hooks are available on Claude Code and Antigravity. OpenAI Codex and Cursor do not expose native `PreToolUse` file hooks; they rely on MCP, the upstream MCP proxy (`railspec mcp -- <upstream>`), and CI `railspec diff-gate`.

| Agent | Native `PreToolUse` file hook | What `railspec setup` installs | Runtime enforcement |
| --- | --- | --- | --- |
| **Antigravity** | Yes | MCP App Studio, `PreToolUse` hook, rules, and skill | Local `PreToolUse` hook on every shell/file/MCP tool call |
| **Claude Code** | Yes | MCP server, `PreToolUse` hook, `/railspec`, and skill | Local `PreToolUse` hook on every shell/file/MCP tool call |
| **OpenAI Codex** | No | `.codex/config.toml` MCP server + `.agents/skills/railspec/` | MCP tools, upstream MCP proxy, and CI `railspec diff-gate` / `railspec verify` |
| **Grok Build / Cursor** | No | `.grok/config.toml`, `.cursor/mcp.json`, and `.cursor/rules/railspec.mdc` | MCP tools, upstream MCP proxy, and CI `railspec diff-gate` / `railspec verify` |

1. **`PreToolUse` Agent Hooks (`railspec hook`):** Wired by `railspec setup claude` and `railspec setup antigravity`. Runs locally on every shell/file/MCP tool call with no LLM or network call. Also blocks direct edits to `@railspec-generated` test files.
2. **RailSpec MCP Server (`railspec mcp`):** Installed by every `railspec setup <agent>` target, including Codex and Cursor. Agents can evaluate tool calls with `guardrail_evaluate_tool_call` before acting.
3. **Transparent Upstream MCP Proxy (`railspec mcp -- <upstream-cmd>`):** Wraps *any* stdio MCP server (Postgres, Stripe, GitHub, Slack, etc.) and intercepts every `tools/call` before forwarding upstream. This is the call-time enforcement path for Codex and Cursor when they talk to other MCP servers.
4. **CI `diff-gate` (`railspec diff-gate` / `railspec verify`):** Inspects git diffs to reject test tampering, `.skip()`, `@ts-ignore`, entrypoint mocking, and weakened `intent.yaml` invariants. Codex and Cursor rely on this CI gate because they do not install a pre-execution file hook.
5. **Standalone CLI / SDK (`railspec guard` / `GuardrailEngine`):** Test payloads in CI or embed `new GuardrailEngine(graph.invariants).evaluate({ tool, payload })` directly in your own TypeScript runtime.
