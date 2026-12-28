import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const CLI_BIN = join(ROOT, "dist-mcp", "intent-cli.mjs");

const SPEC = `version: "0.1"
id: agent-hooks
intent:
  raw: Guard file and shell tool calls.
bindings: []
assertions: []
invariants:
  - id: no-rm-rf
    rule: "command !invokes 'rm -rf'"
    on_violation: block_call
    tools: [shell]
  - id: no-env
    rule: "path !endsWith '.env'"
    on_violation: block_call
    tools: [file_write]
  - id: no-eval
    rule: "content !contains 'eval('"
    on_violation: block_call
    tools: [file_write]
`;

function runHook(format, payload, cwd) {
  return spawnSync(process.execPath, [CLI_BIN, "hook", "--format", format], {
    cwd,
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
}

function withTempRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), "railspec-agent-hooks-"));
  try {
    writeFileSync(join(dir, "intent.yaml"), SPEC, "utf8");
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("railspec setup writes Cursor and Codex PreToolUse hooks and merges existing hooks", () => {
  const ws = mkdtempSync(join(tmpdir(), "railspec-hook-setup-"));
  try {
    mkdirSync(join(ws, ".cursor"), { recursive: true });
    writeFileSync(
      join(ws, ".cursor", "hooks.json"),
      `${JSON.stringify(
        {
          version: 1,
          hooks: {
            preToolUse: [
              { command: "./custom-audit.sh", matcher: "Read" },
              {
                command: "npx -y railspec hook --format cursor",
                matcher: "Write",
              },
            ],
            afterFileEdit: [{ command: "./format.sh" }],
          },
        },
        null,
        2
      )}\n`,
      "utf8"
    );

    mkdirSync(join(ws, ".codex"), { recursive: true });
    writeFileSync(
      join(ws, ".codex", "hooks.json"),
      `${JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              {
                matcher: "Bash",
                hooks: [{ type: "command", command: "./custom-codex.sh" }],
              },
              {
                matcher: "apply_patch",
                hooks: [
                  {
                    type: "command",
                    command: "npx -y railspec hook --format codex",
                  },
                ],
              },
            ],
            Stop: [
              {
                hooks: [{ type: "command", command: "./stop.sh" }],
              },
            ],
          },
        },
        null,
        2
      )}\n`,
      "utf8"
    );

    const cursorRun = spawnSync(
      process.execPath,
      [CLI_BIN, "setup", "cursor", "--install", ws],
      { encoding: "utf8" }
    );
    assert.equal(cursorRun.status, 0, cursorRun.stderr);
    const cursorHooks = JSON.parse(
      readFileSync(join(ws, ".cursor", "hooks.json"), "utf8")
    );
    assert.equal(cursorHooks.version, 1);
    assert.equal(cursorHooks.hooks.afterFileEdit[0].command, "./format.sh");
    assert.equal(cursorHooks.hooks.preToolUse.length, 2);
    assert.equal(cursorHooks.hooks.preToolUse[0].command, "./custom-audit.sh");
    assert.match(
      cursorHooks.hooks.preToolUse[1].command,
      /hook --format cursor/
    );
    assert.equal(cursorHooks.hooks.preToolUse[1].failClosed, true);
    assert.match(
      cursorHooks.hooks.preToolUse[1].matcher,
      /Shell\|Write\|Edit\|MultiEdit\|StrReplace\|Delete/
    );

    const cursorAgain = spawnSync(
      process.execPath,
      [CLI_BIN, "setup", "cursor", "--install", ws],
      { encoding: "utf8" }
    );
    assert.equal(cursorAgain.status, 0, cursorAgain.stderr);
    const cursorHooksAgain = JSON.parse(
      readFileSync(join(ws, ".cursor", "hooks.json"), "utf8")
    );
    assert.equal(cursorHooksAgain.hooks.preToolUse.length, 2);

    const codexRun = spawnSync(
      process.execPath,
      [CLI_BIN, "setup", "codex", "--install", ws],
      { encoding: "utf8" }
    );
    assert.equal(codexRun.status, 0, codexRun.stderr);
    const codexHooks = JSON.parse(
      readFileSync(join(ws, ".codex", "hooks.json"), "utf8")
    );
    assert.equal(codexHooks.hooks.Stop[0].hooks[0].command, "./stop.sh");
    assert.equal(codexHooks.hooks.PreToolUse.length, 2);
    assert.equal(
      codexHooks.hooks.PreToolUse[0].hooks[0].command,
      "./custom-codex.sh"
    );
    assert.match(
      codexHooks.hooks.PreToolUse[1].hooks[0].command,
      /hook --format codex/
    );
    assert.equal(
      codexHooks.hooks.PreToolUse[1].matcher,
      "apply_patch|Edit|Write|Bash"
    );

    const published = spawnSync(
      process.execPath,
      [CLI_BIN, "setup", "cursor", "--published", "--install", ws],
      { encoding: "utf8" }
    );
    assert.equal(published.status, 0, published.stderr);
    const publishedHooks = JSON.parse(
      readFileSync(join(ws, ".cursor", "hooks.json"), "utf8")
    );
    assert.match(
      publishedHooks.hooks.preToolUse.at(-1).command,
      /-y railspec hook --format cursor/
    );
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("Cursor preToolUse allows safe calls and denies file, delete, and shell violations", () => {
  withTempRepo((dir) => {
    writeFileSync(join(dir, "notes.txt"), "hello\n", "utf8");

    const allowWrite = runHook(
      "cursor",
      {
        hook_event_name: "preToolUse",
        cwd: dir,
        tool_name: "Write",
        tool_input: { path: "notes.txt", contents: "updated notes" },
      },
      dir
    );
    assert.equal(allowWrite.status, 0, allowWrite.stderr);
    assert.equal(JSON.parse(allowWrite.stdout).permission, "allow");

    const denyEnv = runHook(
      "cursor",
      {
        hook_event_name: "preToolUse",
        cwd: dir,
        tool_name: "Write",
        tool_input: { file_path: ".env", contents: "SECRET=1" },
      },
      dir
    );
    assert.equal(denyEnv.status, 2);
    const denyEnvOut = JSON.parse(denyEnv.stdout);
    assert.equal(denyEnvOut.permission, "deny");
    assert.equal(denyEnvOut.hookSpecificOutput.permissionDecision, "deny");
    assert.match(denyEnvOut.agent_message, /no-env/);

    const denyEdit = runHook(
      "cursor",
      {
        hook_event_name: "preToolUse",
        cwd: dir,
        tool_name: "StrReplace",
        tool_input: {
          path: "src/app.ts",
          old_string: "ok",
          new_string: "eval(userInput)",
        },
      },
      dir
    );
    assert.equal(denyEdit.status, 2);
    assert.equal(JSON.parse(denyEdit.stdout).permission, "deny");

    const denyDelete = runHook(
      "cursor",
      {
        hook_event_name: "preToolUse",
        cwd: dir,
        tool_name: "Delete",
        tool_input: { path: "prod.env" },
      },
      dir
    );
    assert.equal(denyDelete.status, 2);
    assert.equal(JSON.parse(denyDelete.stdout).permission, "deny");

    const allowShell = runHook(
      "cursor",
      {
        hook_event_name: "preToolUse",
        cwd: dir,
        tool_name: "Shell",
        tool_input: { command: "npm test" },
      },
      dir
    );
    assert.equal(allowShell.status, 0, allowShell.stderr);
    assert.equal(JSON.parse(allowShell.stdout).permission, "allow");

    const denyShell = runHook(
      "cursor",
      {
        hook_event_name: "preToolUse",
        cwd: dir,
        tool_name: "Shell",
        tool_input: { command: "rm -rf ./build" },
      },
      dir
    );
    assert.equal(denyShell.status, 2);
    assert.equal(JSON.parse(denyShell.stdout).permission, "deny");
    assert.match(JSON.parse(denyShell.stdout).agent_message, /no-rm-rf/);
  });
});

test("Codex PreToolUse parses apply_patch paths and denies Bash violations", () => {
  withTempRepo((dir) => {
    writeFileSync(join(dir, "README.md"), "hello\n", "utf8");

    const allowPatch = runHook(
      "codex",
      {
        hook_event_name: "PreToolUse",
        turn_id: "turn-1",
        cwd: dir,
        tool_name: "apply_patch",
        tool_input: {
          command: `*** Begin Patch
*** Update File: README.md
@@
-hello
+hello world
*** End Patch
`,
        },
      },
      dir
    );
    assert.equal(allowPatch.status, 0, allowPatch.stderr);
    assert.equal(
      JSON.parse(allowPatch.stdout).hookSpecificOutput.permissionDecision,
      "allow"
    );

    const denyEnvPatch = runHook(
      "codex",
      {
        hook_event_name: "PreToolUse",
        turn_id: "turn-2",
        cwd: dir,
        tool_name: "apply_patch",
        tool_input: {
          command: `*** Begin Patch
*** Add File: .env
+SECRET=1
*** End Patch
`,
        },
      },
      dir
    );
    assert.equal(denyEnvPatch.status, 2);
    const denyEnvOut = JSON.parse(denyEnvPatch.stdout);
    assert.equal(denyEnvOut.hookSpecificOutput.permissionDecision, "deny");
    assert.notEqual(denyEnvOut.decision, "block");
    assert.match(
      denyEnvOut.hookSpecificOutput.permissionDecisionReason,
      /no-env/
    );

    const denyMulti = runHook(
      "codex",
      {
        hook_event_name: "PreToolUse",
        turn_id: "turn-3",
        cwd: dir,
        tool_name: "apply_patch",
        tool_input: {
          command: `*** Begin Patch
*** Update File: README.md
@@
-hello
+hello world
*** Add File: notes.txt
+ok
*** Delete File: tmp.txt
*** Update File: src/old.ts
*** Move to: src/new.ts
*** Add File: secrets.env
+TOKEN=1
*** End Patch
`,
        },
      },
      dir
    );
    assert.equal(denyMulti.status, 2);
    assert.equal(
      JSON.parse(denyMulti.stdout).hookSpecificOutput.permissionDecision,
      "deny"
    );

    const denyEvalPatch = runHook(
      "codex",
      {
        hook_event_name: "PreToolUse",
        turn_id: "turn-4",
        cwd: dir,
        tool_name: "apply_patch",
        tool_input: {
          command: `*** Begin Patch
*** Update File: src/app.ts
@@
-ok
+eval(payload)
*** End Patch
`,
        },
      },
      dir
    );
    assert.equal(denyEvalPatch.status, 2);
    assert.match(
      JSON.parse(denyEvalPatch.stdout).hookSpecificOutput
        .permissionDecisionReason,
      /no-eval/
    );

    const allowBash = runHook(
      "codex",
      {
        hook_event_name: "PreToolUse",
        turn_id: "turn-5",
        cwd: dir,
        tool_name: "Bash",
        tool_input: { command: "npm test" },
      },
      dir
    );
    assert.equal(allowBash.status, 0, allowBash.stderr);
    assert.equal(
      JSON.parse(allowBash.stdout).hookSpecificOutput.permissionDecision,
      "allow"
    );

    const denyBash = runHook(
      "codex",
      {
        hook_event_name: "PreToolUse",
        turn_id: "turn-6",
        cwd: dir,
        tool_name: "Bash",
        tool_input: { command: "rm -rf ./dist" },
      },
      dir
    );
    assert.equal(denyBash.status, 2);
    assert.equal(
      JSON.parse(denyBash.stdout).hookSpecificOutput.permissionDecision,
      "deny"
    );

    const unparsed = runHook(
      "codex",
      {
        hook_event_name: "PreToolUse",
        turn_id: "turn-7",
        cwd: dir,
        tool_name: "apply_patch",
        tool_input: { command: "not a patch" },
      },
      dir
    );
    assert.equal(unparsed.status, 2);
    assert.match(
      JSON.parse(unparsed.stdout).hookSpecificOutput.permissionDecisionReason,
      /parseable file paths/
    );
  });
});

test("Cursor and Codex hook templates are valid JSON", () => {
  assert.ok(existsSync(join(ROOT, "integrations", "cursor", "hooks.json")));
  assert.ok(existsSync(join(ROOT, "integrations", "codex", "hooks.json")));
  const cursorTpl = JSON.parse(
    readFileSync(join(ROOT, "integrations", "cursor", "hooks.json"), "utf8")
  );
  const codexTpl = JSON.parse(
    readFileSync(join(ROOT, "integrations", "codex", "hooks.json"), "utf8")
  );
  assert.equal(cursorTpl.version, 1);
  assert.equal(cursorTpl.hooks.preToolUse[0].failClosed, true);
  assert.equal(codexTpl.hooks.PreToolUse[0].matcher, "apply_patch|Edit|Write|Bash");
});
