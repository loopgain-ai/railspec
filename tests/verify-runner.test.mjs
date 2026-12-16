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
import { join } from "node:path";
import { build } from "esbuild";

async function loadTsModule(entryPoint) {
  const res = await build({
    entryPoints: [entryPoint],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
  });
  const code = res.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
  return import(dataUrl);
}

test("signature normalizer clusters TS errors, multi-assertion fanout, and error-only drift", async () => {
  const {
    parseTypeScriptErrors,
    clusterAssertionFailures,
    buildDriftTierSignal,
  } = await loadTsModule("src/engine/signatures.ts");

  // 1. TypeScript errors: 2 identical TS2322 errors + 1 TS2304 -> raw_count 3, root_count 2
  const tscOut = [
    "src/a.ts(10,5): error TS2322: Type 'string' is not assignable to type 'number'.",
    "src/b.ts(42,9): error TS2322: Type 'string' is not assignable to type 'number'.",
    "src/c.ts(3,1): error TS2304: Cannot find name 'unknownFn'.",
  ].join("\n");
  const parsedTs = parseTypeScriptErrors(tscOut);
  assert.equal(parsedTs.raw_count, 3);
  assert.equal(parsedTs.root_count, 2);
  assert.equal(parsedTs.signatures.length, 2);
  assert.ok(parsedTs.signatures.some((s) => s.fanout_count === 2));
  assert.ok(parsedTs.signatures.every((s) => /^ts_err_[a-f0-9]{6}$/.test(s.signature_id)));

  // 2. Assertion failure clustering: 2 assertions hitting the same TypeError frame -> fanout_count 2
  const clustered = clusterAssertionFailures([
    {
      assertionId: "assert_refund_cap",
      errorName: "TypeError",
      message: "Cannot read properties of undefined (reading 'amount_cents')",
      topFrame: "at evaluateRefund (src/billing/refund.ts:12:5)",
    },
    {
      assertionId: "assert_currency_rounding",
      errorName: "TypeError",
      message: "Cannot read properties of undefined (reading 'amount_cents')",
      topFrame: "at evaluateRefund (src/billing/refund.ts:12:5)",
    },
    {
      assertionId: "assert_idempotency",
      errorName: "AssertionError",
      message: "Duplicate refund_id returned 200 instead of 409",
      topFrame: "at evaluateRefund (src/billing/refund.ts:28:3)",
    },
  ]);
  assert.equal(clustered.raw_count, 3);
  assert.equal(clustered.root_count, 2);
  assert.deepEqual(clustered.failed_ids, [
    "assert_refund_cap",
    "assert_currency_rounding",
    "assert_idempotency",
  ]);
  const sharedSig = clustered.signatures.find((s) => s.fanout_count === 2);
  assert.ok(sharedSig);
  assert.deepEqual(sharedSig.affected_assertions, [
    "assert_refund_cap",
    "assert_currency_rounding",
  ]);

  // 3. Drift tier counts errors only (warnings never block TARGET_MET)
  const driftSig = buildDriftTierSignal([
    {
      id: "layout-orphan-old",
      severity: "warning",
      category: "layout",
      message: "Orphaned node",
      suggestion: "Prune",
    },
    {
      id: "test-missing-edge-01",
      severity: "error",
      category: "tests",
      nodeId: "edge-01",
      message: "Missing assertion edge-01",
      suggestion: "Compile",
    },
  ]);
  assert.equal(driftSig.raw_count, 1);
  assert.deepEqual(driftSig.failed_checks, ["test-missing-edge-01"]);
  assert.equal(driftSig.signatures.length, 1);
  assert.deepEqual(driftSig.signatures[0].affected_assertions, ["edge-01"]);
});

test("extractVerificationContext computes touched_bindings, coupled_assertion_count, and edit_scope", async () => {
  const { extractVerificationContext } = await loadTsModule(
    "src/engine/verify-context.ts"
  );

  const graph = {
    version: "0.1",
    id: "refund-approval",
    intent: { raw: "Flag large refunds." },
    bindings: [
      {
        id: "bind-refund",
        phrase: "large refunds",
        start: 5,
        end: 18,
        type: "threshold",
        schema_ref: "src/billing/refund.ts#evaluateRefund",
        definition: "amount_cents > 25000",
      },
      {
        id: "bind-email",
        phrase: "notify",
        start: 0,
        end: 4,
        type: "action",
        schema_ref: "src/notify/mailer.ts#sendMail",
        definition: "sendMail()",
      },
    ],
    assertions: [
      {
        id: "a1",
        scenario: "Above threshold",
        binding_id: "bind-refund",
        input: { amount_cents: 30000 },
        expected: { requires_approval: true },
      },
      {
        id: "a2",
        scenario: "Below threshold",
        binding_id: "bind-refund",
        input: { amount_cents: 1000 },
        expected: { requires_approval: false },
      },
      {
        id: "a3",
        scenario: "Mail sent",
        binding_id: "bind-email",
        input: { to: "a@b.com" },
        expected: { sent: true },
      },
    ],
    invariants: [],
  };

  const implCtx = extractVerificationContext({
    graph,
    filesChanged: ["src/billing/refund.ts"],
    deltaDiffText:
      "diff --git a/src/billing/refund.ts b/src/billing/refund.ts\n@@ -1,1 +1,2 @@\n+const ok = true;",
  });
  assert.deepEqual(implCtx.touched_bindings, ["bind-refund"]);
  assert.equal(implCtx.coupled_assertion_count, 2);
  assert.equal(implCtx.edit_scope, "implementation");

  const configCtx = extractVerificationContext({
    graph,
    filesChanged: ["package.json", "tsconfig.json"],
  });
  assert.equal(configCtx.edit_scope, "config");

  const refactorCtx = extractVerificationContext({
    graph,
    filesChanged: ["src/billing/refund.ts"],
    deltaDiffText:
      "diff --git a/src/billing/refund.ts b/src/billing/refund.ts\n@@ -1,1 +1,1 @@\n+export interface RefundInput { amount_cents: number }",
  });
  assert.equal(refactorCtx.edit_scope, "interface_refactor");
});

test("CLI `railspec verify --json` emits validated packets, shadow checkpoints, JSONL logs, file_slice (edge-01), timeout (edge-02), clean compile errors (edge-03), and episode rotation (edge-04)", async () => {
  const { VerificationPacketSchema } = await loadTsModule("src/ir/contract.ts");

  const tmpDir = mkdtempSync(join(tmpdir(), "railspec-verify-"));
  try {
    const git = (args) =>
      spawnSync("git", args, { cwd: tmpDir, encoding: "utf8" });

    assert.equal(git(["init"]).status, 0);
    assert.equal(git(["config", "user.email", "test@railspec.dev"]).status, 0);
    assert.equal(git(["config", "user.name", "RailSpec Test"]).status, 0);

    const specPath = join(tmpDir, "intent.yaml");
    writeFileSync(
      specPath,
      [
        "version: '0.1'",
        "id: refund-check",
        "intent:",
        "  raw: 'Flag large refunds over threshold.'",
        "  entrypoint:",
        "    module: './src/refund.ts'",
        "    function: evaluateRefund",
        "bindings:",
        "  - id: bind-1",
        "    phrase: large refunds",
        "    start: 5",
        "    end: 18",
        "    type: threshold",
        "    schema_ref: src/refund.ts#evaluateRefund",
        "    definition: 'amount_cents > 25000'",
        "assertions:",
        "  - id: assert_refund_cap",
        "    scenario: Above threshold requires approval",
        "    binding_id: bind-1",
        "    input: { amount_cents: 30000 }",
        "    expected: { requires_approval: true }",
        "  - id: assert_refund_small",
        "    scenario: Below threshold auto-approves",
        "    binding_id: bind-1",
        "    input: { amount_cents: 1000 }",
        "    expected: { requires_approval: false }",
        "invariants:",
        "  - id: inv-no-env",
        "    rule: \"path !endsWith '.env'\"",
        "    on_violation: block_call",
        "    tools: [file_write]",
        "",
      ].join("\n"),
      "utf8"
    );

    const testFile = join(tmpDir, "tests", "refund-check.test.ts");
    const compileRes = spawnSync(
      process.execPath,
      [
        "dist-mcp/intent-cli.mjs",
        "compile",
        "--spec",
        specPath,
        "--format",
        "vitest",
        "--out",
        testFile,
      ],
      { encoding: "utf8" }
    );
    assert.equal(compileRes.status, 0, compileRes.stderr);

    mkdirSync(join(tmpDir, "src"), { recursive: true });
    writeFileSync(
      join(tmpDir, "src", "refund.ts"),
      "export function evaluateRefund(input: { amount_cents: number }) { return { requires_approval: input.amount_cents > 25000 }; }\n",
      "utf8"
    );

    assert.equal(git(["add", "."]).status, 0);
    assert.equal(git(["commit", "-m", "initial"]).status, 0);

    // 1. Clean full_suite run with passing Vitest JSON output
    const passVitestJson = JSON.stringify({
      numTotalTests: 2,
      testResults: [
        {
          assertionResults: [
            { title: "assert_refund_cap: Above threshold", status: "passed" },
            { title: "assert_refund_small: Below threshold", status: "passed" },
          ],
        },
      ],
    });
    const passCmd = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(`console.log(${JSON.stringify(passVitestJson)})`)}`;

    const run1 = spawnSync(
      process.execPath,
      [
        "dist-mcp/intent-cli.mjs",
        "verify",
        "--spec",
        specPath,
        "--session",
        "sess_test1",
        "--test-cmd",
        passCmd,
        "--json",
      ],
      { encoding: "utf8" }
    );
    assert.equal(run1.status, 0, run1.stderr || run1.stdout);
    const pkt1 = VerificationPacketSchema.parse(JSON.parse(run1.stdout));
    assert.equal(pkt1.schema_version, "railspec.loopgain.v0.1");
    assert.equal(pkt1.session_id, "sess_test1");
    assert.equal(pkt1.iteration, 1);
    assert.equal(pkt1.reset_reason, "new_task");
    assert.equal(pkt1.target_eligible, true);
    assert.equal(pkt1.verifier_status, "ok");
    assert.equal(pkt1.checkpoint.kind, "git_shadow_ref");
    assert.equal(pkt1.checkpoint.ref, "refs/railspec/snapshots/sess_test1/iter-1");
    assert.equal(pkt1.integrity.passed, true);
    assert.equal(pkt1.error_signal.tiers.assertions.raw_count, 0);
    assert.equal(pkt1.error_signal.tiers.assertions.total, 2);
    assert.equal(pkt1.error_signal.tiers.drift.raw_count, 0);
    assert.match(pkt1.spec.sha256, /^[a-f0-9]{64}$/);
    assert.equal(typeof pkt1.telemetry?.verifier_duration_ms, "number");

    // Verify shadow ref exists in git and .railspec/.gitignore keeps status clean
    assert.equal(
      git(["rev-parse", "--verify", "--quiet", pkt1.checkpoint.ref]).status,
      0
    );
    assert.equal(existsSync(join(tmpDir, ".railspec", ".gitignore")), true);

    // 2. Iteration 2: clean compile failure (build_type > 0) stays verifier_status: "ok" + delta files_changed
    writeFileSync(
      join(tmpDir, "src", "refund.ts"),
      "export function evaluateRefund(input: { amount_cents: number }) { return { requires_approval: input.amount_cents > 25000 }; }\n// edit 2\n",
      "utf8"
    );
    const tsErrCmd = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(
      `console.error("src/refund.ts(1,10): error TS2322: Type 'string' is not assignable to type 'number'."); process.exit(2);`
    )}`;
    const run2 = spawnSync(
      process.execPath,
      [
        "dist-mcp/intent-cli.mjs",
        "verify",
        "--spec",
        specPath,
        "--build-cmd",
        tsErrCmd,
        "--test-cmd",
        passCmd,
        "--json",
      ],
      { encoding: "utf8" }
    );
    assert.equal(run2.status, 2);
    const pkt2 = VerificationPacketSchema.parse(JSON.parse(run2.stdout));
    assert.equal(pkt2.episode_id, pkt1.episode_id);
    assert.equal(pkt2.iteration, 2);
    assert.equal(pkt2.reset_reason, null);
    assert.equal(pkt2.verifier_status, "ok");
    assert.equal(pkt2.error_signal.tiers.build_type.raw_count, 1);
    assert.equal(pkt2.error_signal.tiers.build_type.root_count, 1);
    assert.deepEqual(pkt2.checkpoint.files_changed, ["src/refund.ts"]);
    assert.deepEqual(pkt2.context?.touched_bindings, ["bind-1"]);
    assert.equal(pkt2.context?.coupled_assertion_count, 2);

    // 3. Iteration 3: file_slice scope forces target_eligible: false
    const run3 = spawnSync(
      process.execPath,
      [
        "dist-mcp/intent-cli.mjs",
        "verify",
        "--spec",
        specPath,
        "--scope",
        "file_slice",
        "--test-cmd",
        passCmd,
        "--json",
      ],
      { encoding: "utf8" }
    );
    assert.equal(run3.status, 0);
    const pkt3 = VerificationPacketSchema.parse(JSON.parse(run3.stdout));
    assert.equal(pkt3.iteration, 3);
    assert.equal(pkt3.verification_scope, "file_slice");
    assert.equal(pkt3.target_eligible, false);

    // 4. Iteration 4: runner timeout emits verifier_status: "timeout" and target_eligible: false
    const slowCmd = `${JSON.stringify(process.execPath)} -e "setTimeout(() => {}, 5000)"`;
    const run4 = spawnSync(
      process.execPath,
      [
        "dist-mcp/intent-cli.mjs",
        "verify",
        "--spec",
        specPath,
        "--test-cmd",
        slowCmd,
        "--timeout-ms",
        "150",
        "--json",
      ],
      { encoding: "utf8" }
    );
    assert.equal(run4.status, 2);
    const pkt4 = VerificationPacketSchema.parse(JSON.parse(run4.stdout));
    assert.equal(pkt4.verifier_status, "timeout");
    assert.equal(pkt4.target_eligible, false);

    // Check episode JSONL log has 4 valid lines for episode 1
    const ep1LogPath = join(
      tmpDir,
      ".railspec",
      "episodes",
      `${pkt1.episode_id}.jsonl`
    );
    const ep1Lines = readFileSync(ep1LogPath, "utf8").trim().split("\n");
    assert.equal(ep1Lines.length, 4);

    // 5. Spec SHA-256 change rotates episode_id and resets iteration to 1 with reset_reason: "spec_changed"
    const updatedSpec = readFileSync(specPath, "utf8") + "\n# comment edit\n";
    writeFileSync(specPath, updatedSpec, "utf8");
    const run5 = spawnSync(
      process.execPath,
      [
        "dist-mcp/intent-cli.mjs",
        "verify",
        "--spec",
        specPath,
        "--test-cmd",
        passCmd,
        "--json",
      ],
      { encoding: "utf8" }
    );
    assert.equal(run5.status, 0);
    const pkt5 = VerificationPacketSchema.parse(JSON.parse(run5.stdout));
    assert.notEqual(pkt5.episode_id, pkt1.episode_id);
    assert.equal(pkt5.iteration, 1);
    assert.equal(pkt5.reset_reason, "spec_changed");
    assert.notEqual(pkt5.spec.sha256, pkt1.spec.sha256);

    // 6. Per-spec episode isolation: verifying a feature spec maintains an independent episode & iteration counter
    mkdirSync(join(tmpDir, "specs"), { recursive: true });
    const featSpecPath = join(tmpDir, "specs", "feature.intent.yaml");
    writeFileSync(
      featSpecPath,
      [
        "version: '0.1'",
        "id: feature-check",
        "intent:",
        "  raw: 'Check feature spec isolation.'",
        "bindings: []",
        "assertions: []",
        "invariants: []",
        "",
      ].join("\n"),
      "utf8"
    );
    const featRun = spawnSync(
      process.execPath,
      [
        "dist-mcp/intent-cli.mjs",
        "verify",
        "--spec",
        featSpecPath,
        "--json",
      ],
      { encoding: "utf8" }
    );
    assert.equal(featRun.status, 0, featRun.stderr || featRun.stdout);
    const featPkt = VerificationPacketSchema.parse(JSON.parse(featRun.stdout));
    assert.equal(featPkt.spec.path, "specs/feature.intent.yaml");
    assert.equal(featPkt.iteration, 1);
    assert.notEqual(featPkt.episode_id, pkt5.episode_id);

    // Root spec continues at iter 2 without being reset by the feature spec run
    const rootRunNext = spawnSync(
      process.execPath,
      [
        "dist-mcp/intent-cli.mjs",
        "verify",
        "--spec",
        specPath,
        "--test-cmd",
        passCmd,
        "--json",
      ],
      { encoding: "utf8" }
    );
    assert.equal(rootRunNext.status, 0);
    const rootPktNext = VerificationPacketSchema.parse(
      JSON.parse(rootRunNext.stdout)
    );
    assert.equal(rootPktNext.episode_id, pkt5.episode_id);
    assert.equal(rootPktNext.iteration, 2);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
