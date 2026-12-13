import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import esbuild from "esbuild";

async function bundleTsModule(entryPoint) {
  const result = await esbuild.build({
    entryPoints: [entryPoint],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
}

const yamlMod = await bundleTsModule("src/ir/yaml.ts");
const driftMod = await bundleTsModule("src/engine/drift.ts");
const guardrailMod = await bundleTsModule("src/runtime/guardrail.ts");

function makeSpec({
  invariants = [],
  assertions = [],
  overrides = undefined,
} = {}) {
  return {
    version: "0.2",
    id: "billing-service",
    intent: { raw: "Process billing safely." },
    bindings: [],
    assertions,
    invariants,
    ...(overrides ? { overrides } : {}),
  };
}

test("pr-drift-bot: diffIntentGraphs, sticky PR comments, CLI --base, and edge-01..edge-09", () => {
  // edge-01: PR tightens numeric guardrail (<= 500 -> <= 250) -> green check, silent (null comment)
  const baseTight = makeSpec({
    invariants: [
      { id: "inv-01", rule: "batch_size <= 500", on_violation: "block_call" },
    ],
  });
  const headTight = makeSpec({
    invariants: [
      { id: "inv-01", rule: "batch_size <= 250", on_violation: "block_call" },
    ],
  });
  const tightDiff = driftMod.diffIntentGraphs(baseTight, headTight);
  assert.equal(tightDiff.report.clean, true);
  assert.equal(tightDiff.guardrailChanges[0].kind, "tightened");
  assert.equal(
    driftMod.formatPrDriftComment("intent.yaml", tightDiff, {
      existingStickyComment: false,
    }),
    null
  );

  // Weakened numeric bound (<= 500 -> <= 5000), downgraded on_violation, added when:, narrowed tools, removed rule
  const baseStrict = makeSpec({
    invariants: [
      { id: "inv-cap", rule: "batch_size <= 500", on_violation: "block_call" },
      { id: "inv-sev", rule: "amount_cents <= 25000", on_violation: "block_call" },
      { id: "inv-del", rule: "command !invokes 'rm -rf'", on_violation: "block_call" },
      { id: "inv-scope", rule: "path !endsWith '.env'", on_violation: "block_call", tools: ["file_write", "shell"] },
    ],
  });
  const headWeak = makeSpec({
    invariants: [
      { id: "inv-cap", rule: "batch_size <= 5000", on_violation: "block_call" },
      { id: "inv-sev", rule: "amount_cents <= 25000", on_violation: "require_approval", when: "env == 'prod'" },
      { id: "inv-scope", rule: "path !endsWith '.env'", on_violation: "block_call", tools: ["file_write"] },
    ],
  });
  const weakDiff = driftMod.diffIntentGraphs(baseStrict, headWeak);
  assert.equal(weakDiff.report.clean, false);
  assert.equal(weakDiff.report.errorCount, 4);
  const weakComment = driftMod.formatPrDriftComment("intent.yaml", weakDiff);
  assert.ok(weakComment.includes(driftMod.PR_STICKY_COMMENT_MARKER));
  assert.ok(weakComment.includes("Guardrail Changes"));
  assert.ok(weakComment.includes("/railspec ack"));

  // edge-02: Non-numeric invariant rule rewritten -> modified (warning, review required)
  const baseRegex = makeSpec({
    invariants: [
      { id: "inv-01", rule: "command !contains 'rm -rf'", on_violation: "block_call" },
    ],
  });
  const headRegex = makeSpec({
    invariants: [
      { id: "inv-01", rule: "command !matches '^rm\\\\s+-rf'", on_violation: "block_call" },
    ],
  });
  const regexDiff = driftMod.diffIntentGraphs(baseRegex, headRegex);
  assert.equal(regexDiff.report.errorCount, 0);
  assert.equal(regexDiff.report.warningCount, 1);
  assert.equal(regexDiff.guardrailChanges[0].kind, "modified");

  // edge-03: Cross-repo schema break in private repo -> redacted without leaking private spec text
  const redactedComment = driftMod.formatPrDriftComment("intent.yaml", tightDiff, {
    crossRepoImpacts: [
      { repo: "org/private-notifications", symbol: "User.last_login_at", redacted: true },
    ],
  });
  assert.ok(redactedComment.includes("another private org repository"));
  assert.equal(redactedComment.includes("private-notifications"), false);

  // edge-04: Previously drifted PR becomes clean -> updates sticky comment in place to Resolved
  const resolvedComment = driftMod.formatPrDriftComment("intent.yaml", tightDiff, {
    existingStickyComment: true,
  });
  assert.ok(resolvedComment.includes(driftMod.PR_STICKY_COMMENT_MARKER));
  assert.ok(resolvedComment.includes("All Issues Resolved"));

  // edge-05 & edge-06 & edge-07: Guardrail runtime invariants for PR drift checks
  const prBotInvariants = [
    { id: "inv-01", rule: "webhook_signature_valid == true", on_violation: "block_call", tools: ["pr_bot.handle_webhook"] },
    { id: "inv-02", rule: "execute_repo_code == false", on_violation: "halt_and_alert", tools: ["pr_bot.run_drift_check"] },
    { id: "inv-03", rule: "weakened_invariants_count == 0", on_violation: "block_call", tools: ["pr_bot.commit_fix"] },
    { id: "inv-04", rule: "is_self_ack == false", on_violation: "block_call", tools: ["pr_bot.record_ack"] },
    { id: "inv-05", rule: "branch !matches '^(main|master)$'", on_violation: "block_call", tools: ["pr_bot.commit_fix"] },
  ];
  const engine = new guardrailMod.GuardrailEngine(prBotInvariants);
  // edge-06: self-ack blocked
  assert.equal(
    engine.evaluate({ tool: "pr_bot.record_ack", payload: { is_self_ack: true } }).allowed,
    false
  );
  // edge-05: /railspec fix cannot commit to main or weaken invariants
  assert.equal(
    engine.evaluate({
      tool: "pr_bot.commit_fix",
      payload: { branch: "main", weakened_invariants_count: 0 },
    }).allowed,
    false
  );
  assert.equal(
    engine.evaluate({
      tool: "pr_bot.commit_fix",
      payload: { branch: "feat/my-pr", weakened_invariants_count: 1 },
    }).allowed,
    false
  );
  // edge-07 / webhook & code execution guards
  assert.equal(
    engine.evaluate({
      tool: "pr_bot.handle_webhook",
      payload: { webhook_signature_valid: false },
    }).allowed,
    false
  );
  assert.equal(
    engine.evaluate({
      tool: "pr_bot.run_drift_check",
      payload: { execute_repo_code: true, persist_source_code: false },
    }).allowed,
    false
  );

  // edge-08: PR deletes a locked edge-case assertion -> warning in default, error in strict mode
  const baseWithAssertion = makeSpec({
    assertions: [
      {
        id: "edge-03",
        scenario: "Upgraded user skipped",
        input: { status: "paid" },
        expected: { action: "skip" },
      },
    ],
  });
  const headDroppedAssertion = makeSpec({ assertions: [] });
  const droppedWarn = driftMod.diffIntentGraphs(baseWithAssertion, headDroppedAssertion);
  assert.deepEqual(droppedWarn.droppedAssertionIds, ["edge-03"]);
  assert.equal(droppedWarn.report.warningCount, 1);
  assert.equal(droppedWarn.report.errorCount, 0);

  const droppedStrict = driftMod.diffIntentGraphs(baseWithAssertion, headDroppedAssertion, {
    strict: true,
  });
  assert.equal(droppedStrict.report.errorCount, 1);

  // edge-09: Invalid intent.yaml fails closed in CLI drift
  const tmpDir = mkdtempSync(join(tmpdir(), "railspec-m2-cli-"));
  const basePath = join(tmpDir, "base.intent.yaml");
  const headPath = join(tmpDir, "head.intent.yaml");
  const brokenPath = join(tmpDir, "broken.intent.yaml");

  writeFileSync(basePath, yamlMod.serializeIntentYaml(baseStrict), "utf8");
  writeFileSync(headPath, yamlMod.serializeIntentYaml(headWeak), "utf8");
  writeFileSync(brokenPath, "version: '0.1'\nid: broken\ninvariants: [not_valid\n", "utf8");

  const cliDiff = spawnSync(
    "node",
    ["dist-mcp/intent-cli.mjs", "drift", "--spec", headPath, "--base", basePath],
    { encoding: "utf8" }
  );
  assert.equal(cliDiff.status, 2);
  const parsedDiff = JSON.parse(cliDiff.stdout);
  assert.equal(parsedDiff.clean, false);
  assert.equal(parsedDiff.errorCount, 4);
  assert.equal(parsedDiff.contractDiff.guardrailChanges.length, 4);

  const cliBroken = spawnSync(
    "node",
    ["dist-mcp/intent-cli.mjs", "drift", "--spec", brokenPath],
    { encoding: "utf8" }
  );
  assert.notEqual(cliBroken.status, 0);
});
