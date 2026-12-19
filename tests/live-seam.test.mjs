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

const CLI_BIN = resolve("dist-mcp/intent-cli.mjs");

function makeMockControllerCmd(scratchDir, name, decisionOverride) {
  const scriptPath = join(scratchDir, `${name}.cjs`);
  const script = `const fs = require("node:fs");
const raw = fs.readFileSync(0, "utf8").trim();
const req = JSON.parse(raw);
const pkt = req.packet;
const override = ${JSON.stringify(decisionOverride)};
const out = {
  schema_version: "railspec.loopgain.v0.1",
  session_id: pkt.session_id,
  episode_id: pkt.episode_id,
  iteration: pkt.iteration,
  admitted: override.admitted ?? true,
  state: override.state,
  action: override.action,
  rollback_target: override.rollback_target ?? null,
  metrics: {
    scalar_mode: req.scalar_mode || "deduped_root_sum",
    current_error: override.current_error ?? 5.0,
    best_error: override.best_error ?? 1.0,
    best_iteration: override.best_iteration ?? 1,
    ab_smooth: 1.5,
    iterations_used: pkt.iteration,
  },
  diagnostic: {
    pattern: override.pattern ?? "diverging_spike",
    repeating_signatures: [],
  },
};
process.stdout.write(JSON.stringify(out) + "\\n");
`;
  writeFileSync(scriptPath, script, "utf8");
  return `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`;
}

function setupTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "railspec-live-seam-"));
  const git = (args) => {
    const res = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    return res;
  };
  git(["init"]);
  git(["config", "user.email", "seam@railspec.dev"]);
  git(["config", "user.name", "RailSpec Seam"]);

  const specPath = join(dir, "intent.yaml");
  writeFileSync(
    specPath,
    [
      "version: '0.1'",
      "id: live-seam-spec",
      "intent:",
      "  raw: 'Keep refund logic safe.'",
      "bindings: []",
      "assertions: []",
      "invariants: []",
      "",
    ].join("\n"),
    "utf8"
  );

  mkdirSync(join(dir, "src"), { recursive: true });
  const srcFile = join(dir, "src", "refund.ts");
  writeFileSync(srcFile, "export const version = 'v0';\n", "utf8");

  git(["add", "."]);
  git(["commit", "-m", "initial"]);

  return { dir, specPath, srcFile };
}

test("Step 4 live seam: rollback CLI rejects unsafe refs, shadow mode logs without rollback, enforce mode restores checkpoint and escalates", () => {
  const repo = setupTempRepo();
  const scratchDir = mkdtempSync(join(tmpdir(), "railspec-mock-lg-"));
  try {
    // 1. Iteration 1: write good v1 state and capture shadow ref iter-1
    writeFileSync(repo.srcFile, "export const version = 'v1-best';\n", "utf8");
    const run1 = spawnSync(
      process.execPath,
      [
        CLI_BIN,
        "verify",
        "--spec",
        repo.specPath,
        "--session",
        "sess_seam",
        "--episode",
        "ep_seam",
        "--json",
      ],
      { encoding: "utf8" }
    );
    assert.equal(run1.status, 0, run1.stderr || run1.stdout);
    const pkt1 = JSON.parse(run1.stdout);
    const iter1Ref = pkt1.checkpoint.ref;
    assert.equal(iter1Ref, "refs/railspec/snapshots/sess_seam/iter-1");

    // 2. Reject unsafe rollback ref outside refs/railspec/snapshots/
    const badRb = spawnSync(
      process.execPath,
      [
        CLI_BIN,
        "rollback",
        "--spec",
        repo.specPath,
        "--ref",
        "refs/heads/main",
        "--json",
      ],
      { encoding: "utf8" }
    );
    assert.equal(badRb.status, 2);
    assert.equal(JSON.parse(badRb.stdout).restored, false);

    // 3. Mutate file to bad v2 state -> run verify in SHADOW mode with rollback decision
    writeFileSync(repo.srcFile, "export const version = 'v2-broken';\n", "utf8");
    const rollbackController = makeMockControllerCmd(scratchDir, "rollback-lg", {
      state: "DIVERGING",
      action: "rollback_and_escalate_gate2",
      rollback_target: {
        iteration: 1,
        best_error: 0.0,
        checkpoint: { kind: "git_shadow_ref", ref: iter1Ref },
      },
    });

    const shadowRun = spawnSync(
      process.execPath,
      [
        CLI_BIN,
        "verify",
        "--spec",
        repo.specPath,
        "--loopgain-cmd",
        rollbackController,
        "--mode",
        "shadow",
        "--json",
      ],
      { encoding: "utf8" }
    );
    assert.equal(shadowRun.status, 0, shadowRun.stderr || shadowRun.stdout);
    const shadowJson = JSON.parse(shadowRun.stdout);
    assert.equal(shadowJson.mode, "shadow");
    assert.equal(shadowJson.decision.action, "rollback_and_escalate_gate2");
    assert.equal(shadowJson.rollback, undefined);
    // File MUST remain v2-broken in shadow mode
    assert.equal(
      readFileSync(repo.srcFile, "utf8"),
      "export const version = 'v2-broken';\n"
    );
    // Decisions log MUST be written alongside episode log
    const decisionsLog = join(
      repo.dir,
      ".railspec",
      "episodes",
      "ep_seam.decisions.jsonl"
    );
    assert.equal(existsSync(decisionsLog), true);

    // 4. PostToolUse hook on read_file skips verification (episode line count stays at 2)
    const episodeLog = join(repo.dir, ".railspec", "episodes", "ep_seam.jsonl");
    const linesBeforeRead = readFileSync(episodeLog, "utf8")
      .trim()
      .split("\n").length;
    const postRead = spawnSync(
      process.execPath,
      [
        CLI_BIN,
        "hook",
        "--format",
        "antigravity",
        "--mode",
        "enforce",
        "--loopgain-cmd",
        rollbackController,
      ],
      {
        input: JSON.stringify({
          hookEventName: "PostToolUse",
          cwd: repo.dir,
          workspacePaths: [repo.dir],
          toolCall: { name: "read_file", args: { Path: repo.srcFile } },
        }),
        encoding: "utf8",
      }
    );
    assert.equal(postRead.status, 0);
    assert.equal(postRead.stdout.trim(), "{}");
    const linesAfterRead = readFileSync(episodeLog, "utf8")
      .trim()
      .split("\n").length;
    assert.equal(linesAfterRead, linesBeforeRead);

    // 5. Stop hook in ENFORCE mode (Claude format) restores v1-best checkpoint & returns Gate 2 block
    const stopEnforce = spawnSync(
      process.execPath,
      [
        CLI_BIN,
        "hook",
        "--format",
        "claude",
        "--mode",
        "enforce",
        "--loopgain-cmd",
        rollbackController,
      ],
      {
        input: JSON.stringify({
          hook_event_name: "Stop",
          cwd: repo.dir,
          session_id: "sess_seam",
        }),
        encoding: "utf8",
      }
    );
    assert.equal(stopEnforce.status, 0, stopEnforce.stderr);
    const stopOut = JSON.parse(stopEnforce.stdout);
    assert.equal(stopOut.decision, "block");
    assert.match(stopOut.reason, /\[GATE 2 — LOOPGAIN HALT\]/);
    assert.match(stopOut.reason, /Rolled back workspace to best checkpoint/);
    // Workspace file MUST be restored to v1-best, while .railspec/ logs remain intact!
    assert.equal(
      readFileSync(repo.srcFile, "utf8"),
      "export const version = 'v1-best';\n"
    );
    assert.equal(existsSync(episodeLog), true);

    // 6. Stop hook in ENFORCE mode (Antigravity format) on Gate 3 integrity violation returns force_ask
    const gate3Controller = makeMockControllerCmd(scratchDir, "gate3-lg", {
      admitted: false,
      state: "REJECTED_INTEGRITY",
      action: "escalate_gate3",
      pattern: "integrity_violation",
    });
    const gate3Stop = spawnSync(
      process.execPath,
      [
        CLI_BIN,
        "hook",
        "--format",
        "antigravity",
        "--mode",
        "enforce",
        "--loopgain-cmd",
        gate3Controller,
      ],
      {
        input: JSON.stringify({
          hookEventName: "Stop",
          cwd: repo.dir,
          workspacePaths: [repo.dir],
        }),
        encoding: "utf8",
      }
    );
    assert.equal(gate3Stop.status, 0, gate3Stop.stderr);
    const gate3Out = JSON.parse(gate3Stop.stdout);
    assert.equal(gate3Out.decision, "force_ask");
    assert.match(gate3Out.reason, /\[GATE 3 — INTEGRITY VIOLATION\]/);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
    rmSync(scratchDir, { recursive: true, force: true });
  }
});

test("detectGraphDrift flags duplicate and conflicting invariant rules", async () => {
  const { build } = await import("esbuild");
  const res = await build({
    entryPoints: ["src/engine/drift.ts"],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
  });
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(res.outputFiles[0].text).toString("base64")}`
  );

  const report = mod.detectGraphDrift({
    version: "0.1",
    id: "dup-check",
    intent: { raw: "Check duplicate rules." },
    bindings: [],
    assertions: [],
    invariants: [
      {
        id: "inv-01",
        rule: "command !invokes 'rm -rf'",
        on_violation: "block_call",
        tools: ["shell"],
      },
      {
        id: "inv-02",
        rule: "command !invokes 'rm -rf'",
        on_violation: "block_call",
        tools: ["shell"],
      },
      {
        id: "inv-03",
        rule: "command !invokes 'git push --force'",
        on_violation: "require_approval",
        tools: ["shell"],
      },
      {
        id: "inv-04",
        rule: "command !invokes 'git push --force'",
        on_violation: "block_call",
        tools: ["shell"],
      },
    ],
  });

  assert.equal(report.clean, false);
  assert.ok(report.findings.some((f) => f.id === "invariant-dup-rule-inv-02"));
  assert.ok(report.findings.some((f) => f.id === "invariant-conflict-inv-04"));
});

test("Episode auto-rotation: rotates on SessionStart, terminal LoopGain decisions, and changed session_id, while keeping non-terminal iterations together", () => {
  const repo = setupTempRepo();
  const scratchDir = mkdtempSync(join(tmpdir(), "railspec-autorotate-lg-"));
  try {
    const readState = () =>
      JSON.parse(
        readFileSync(join(repo.dir, ".railspec", "episode-state.json"), "utf8")
      );
    const readLastPacket = (episodeId) => {
      const lines = readFileSync(
        join(repo.dir, ".railspec", "episodes", `${episodeId}.jsonl`),
        "utf8"
      )
        .trim()
        .split("\n");
      return JSON.parse(lines[lines.length - 1]);
    };

    const runPostEdit = (controllerCmd, extraPayload = {}) => {
      const res = spawnSync(
        process.execPath,
        [
          CLI_BIN,
          "hook",
          "--format",
          "antigravity",
          "--mode",
          "shadow",
          "--loopgain-cmd",
          controllerCmd,
        ],
        {
          input: JSON.stringify({
            hookEventName: "PostToolUse",
            cwd: repo.dir,
            workspacePaths: [repo.dir],
            toolCall: { name: "edit_file", args: { Path: repo.srcFile } },
            ...extraPayload,
          }),
          encoding: "utf8",
        }
      );
      assert.equal(res.status, 0, res.stderr || res.stdout);
      assert.equal(res.stdout.trim(), "{}");
      return readState();
    };

    const continueController = makeMockControllerCmd(scratchDir, "continue-lg", {
      state: "CONVERGING",
      action: "continue",
      pattern: "none",
      current_error: 2.0,
    });
    const completeController = makeMockControllerCmd(scratchDir, "complete-lg", {
      state: "TARGET_MET",
      action: "complete",
      pattern: "none",
      current_error: 0.0,
      best_error: 0.0,
    });
    const gate2Controller = makeMockControllerCmd(scratchDir, "gate2-lg", {
      state: "STALLING",
      action: "escalate_gate2",
      pattern: "flatline_stall",
      current_error: 3.0,
    });
    const rollbackGate2Controller = makeMockControllerCmd(
      scratchDir,
      "rollback-gate2-lg",
      {
        state: "DIVERGING",
        action: "rollback_and_escalate_gate2",
        pattern: "diverging_spike",
        current_error: 6.0,
      }
    );
    const gate3Controller = makeMockControllerCmd(scratchDir, "gate3-lg", {
      admitted: false,
      state: "REJECTED_INTEGRITY",
      action: "escalate_gate3",
      pattern: "integrity_violation",
    });

    // 1. SessionStart before any episode exists should be a clean no-op (no .railspec/ created)
    const preInitSession = spawnSync(
      process.execPath,
      [CLI_BIN, "hook", "--format", "antigravity"],
      {
        input: JSON.stringify({
          hookEventName: "SessionStart",
          cwd: repo.dir,
          workspacePaths: [repo.dir],
        }),
        encoding: "utf8",
      }
    );
    assert.equal(preInitSession.status, 0);
    assert.equal(preInitSession.stdout.trim(), "{}");
    assert.equal(existsSync(join(repo.dir, ".railspec")), false);

    // 2. First edit starts ep1 (iter 1, reset_reason: "new_task"); second edit with continue stays on ep1 (iter 2)
    writeFileSync(repo.srcFile, "export const version = 'e1';\n", "utf8");
    const st1 = runPostEdit(continueController);
    const ep1 = st1.episode_id;
    assert.equal(st1.iteration, 1);
    assert.equal(readLastPacket(ep1).reset_reason, "new_task");

    writeFileSync(repo.srcFile, "export const version = 'e2';\n", "utf8");
    const st2 = runPostEdit(continueController);
    assert.equal(st2.episode_id, ep1);
    assert.equal(st2.iteration, 2);
    assert.equal(readLastPacket(ep1).reset_reason, null);

    // 3. Non-terminal escalate_gate3 does NOT rotate on the next edit
    writeFileSync(repo.srcFile, "export const version = 'e3';\n", "utf8");
    const st3 = runPostEdit(gate3Controller);
    assert.equal(st3.episode_id, ep1);
    assert.equal(st3.iteration, 3);

    writeFileSync(repo.srcFile, "export const version = 'e4';\n", "utf8");
    const st4 = runPostEdit(completeController);
    assert.equal(st4.episode_id, ep1);
    assert.equal(st4.iteration, 4);

    // 4. Previous episode hit terminal `complete` -> next edit rotates to ep2 (iter 1, reset_reason: "new_task")
    writeFileSync(repo.srcFile, "export const version = 'e5';\n", "utf8");
    const st5 = runPostEdit(gate2Controller);
    const ep2 = st5.episode_id;
    assert.notEqual(ep2, ep1);
    assert.equal(st5.iteration, 1);
    assert.equal(readLastPacket(ep2).reset_reason, "new_task");

    // 5. Previous episode hit terminal `escalate_gate2` -> next edit rotates to ep3
    writeFileSync(repo.srcFile, "export const version = 'e6';\n", "utf8");
    const st6 = runPostEdit(rollbackGate2Controller);
    const ep3 = st6.episode_id;
    assert.notEqual(ep3, ep2);
    assert.equal(st6.iteration, 1);
    assert.equal(readLastPacket(ep3).reset_reason, "new_task");

    // 6. Previous episode hit terminal `rollback_and_escalate_gate2` -> next edit rotates to ep4
    writeFileSync(repo.srcFile, "export const version = 'e7';\n", "utf8");
    const st7 = runPostEdit(continueController);
    const ep4 = st7.episode_id;
    const sessBeforeStart = st7.session_id;
    assert.notEqual(ep4, ep3);
    assert.equal(st7.iteration, 1);
    assert.equal(readLastPacket(ep4).reset_reason, "new_task");

    // 7. SessionStart marks ep4 for reset (preserving ep4 metadata until next edit) -> next edit rotates to ep5
    const sessionStartRes = spawnSync(
      process.execPath,
      [CLI_BIN, "hook", "--format", "antigravity"],
      {
        input: JSON.stringify({
          hookEventName: "SessionStart",
          cwd: repo.dir,
          workspacePaths: [repo.dir],
        }),
        encoding: "utf8",
      }
    );
    assert.equal(sessionStartRes.status, 0);
    assert.equal(sessionStartRes.stdout.trim(), "{}");
    const stateAfterSessionStart = readState();
    assert.equal(stateAfterSessionStart.episode_id, ep4);
    assert.equal(stateAfterSessionStart.pending_reset_reason, "new_task");

    writeFileSync(repo.srcFile, "export const version = 'e8';\n", "utf8");
    const st8 = runPostEdit(continueController);
    const ep5 = st8.episode_id;
    assert.notEqual(ep5, ep4);
    assert.notEqual(st8.session_id, sessBeforeStart);
    assert.equal(st8.iteration, 1);
    assert.equal(st8.pending_reset_reason, undefined);
    assert.equal(readLastPacket(ep5).reset_reason, "new_task");

    // Subsequent edit in the same new session continues ep5 (iter 2)
    writeFileSync(repo.srcFile, "export const version = 'e9';\n", "utf8");
    const st9 = runPostEdit(continueController);
    assert.equal(st9.episode_id, ep5);
    assert.equal(st9.iteration, 2);
    assert.equal(readLastPacket(ep5).reset_reason, null);

    // 8. Explicit host session_id change also rotates episode_id
    writeFileSync(repo.srcFile, "export const version = 'e10';\n", "utf8");
    const st10 = runPostEdit(continueController, {
      session_id: "sess_host_new_42",
    });
    assert.notEqual(st10.episode_id, ep5);
    assert.equal(st10.session_id, "sess_host_new_42");
    assert.equal(st10.iteration, 1);
    assert.equal(readLastPacket(st10.episode_id).reset_reason, "new_task");
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
    rmSync(scratchDir, { recursive: true, force: true });
  }
});
