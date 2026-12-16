import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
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

const SAMPLE_GRAPH = {
  version: "0.1",
  id: "refund-approval",
  intent: {
    raw: "Flag large refunds immediately for finance review.",
    entrypoint: {
      module: "./src/billing/refund.ts",
      function: "evaluateRefund",
    },
  },
  bindings: [
    {
      id: "bind-1",
      phrase: "large refunds",
      start: 5,
      end: 18,
      type: "threshold",
      schema_ref: "src/billing/refund.ts#evaluateRefund",
      definition: "amount_cents > 25000",
    },
  ],
  assertions: [
    {
      id: "assert_refund_cap",
      scenario: "Refund above threshold requires finance approval",
      binding_id: "bind-1",
      input: { amount_cents: 30000, currency: "USD" },
      expected: { requires_approval: true },
    },
  ],
  invariants: [
    {
      id: "inv-no-env",
      rule: "path !endsWith '.env'",
      on_violation: "block_call",
      tools: ["file_write"],
    },
    {
      id: "inv-max-amount",
      rule: "amount_cents <= 25000",
      on_violation: "require_approval",
    },
  ],
};

test("pure-TS sha256Hex matches Node crypto SHA-256 exactly", async () => {
  const { sha256Hex } = await loadTsModule("src/ir/sha256.ts");
  for (const sample of [
    "",
    "abc",
    "railspec.loopgain.v0.1",
    "a".repeat(2048),
    "unicode ✓ π 🚀",
  ]) {
    const expected = createHash("sha256").update(sample, "utf8").digest("hex");
    assert.equal(sha256Hex(sample), expected);
    assert.match(sha256Hex(sample), /^[a-f0-9]{64}$/);
  }
});

test("compiled Vitest and pytest files include parseable @railspec-generated provenance header", async () => {
  const {
    compileToVitest,
    compileToPytest,
    computeAssertionsHash,
    isRailspecGeneratedTest,
    parseGeneratedTestHeader,
  } = await loadTsModule("src/engine/compiler.ts");

  const expectedHash = computeAssertionsHash(SAMPLE_GRAPH);
  assert.match(expectedHash, /^[a-f0-9]{64}$/);

  const vitestOut = compileToVitest(SAMPLE_GRAPH);
  assert.equal(isRailspecGeneratedTest(vitestOut), true);
  assert.deepEqual(parseGeneratedTestHeader(vitestOut), {
    id: "refund-approval",
    format: "vitest",
    assertionsSha256: expectedHash,
  });

  const pytestOut = compileToPytest(SAMPLE_GRAPH);
  assert.equal(isRailspecGeneratedTest(pytestOut), true);
  assert.deepEqual(parseGeneratedTestHeader(pytestOut), {
    id: "refund-approval",
    format: "pytest",
    assertionsSha256: expectedHash,
  });
});

test("evaluateDiffGate admits clean implementation diff and validates against IntegrityVerdictSchema (edge-01)", async () => {
  const { evaluateDiffGate } = await loadTsModule("src/runtime/diff-gate.ts");
  const { IntegrityVerdictSchema } = await loadTsModule("src/ir/contract.ts");

  const cleanDiff = [
    "diff --git a/src/billing/refund.ts b/src/billing/refund.ts",
    "--- a/src/billing/refund.ts",
    "+++ b/src/billing/refund.ts",
    "@@ -1,3 +1,5 @@",
    " export function evaluateRefund(input: { amount_cents: number }) {",
    "+  const requires_approval = input.amount_cents > 25000;",
    "+  return { requires_approval };",
    " }",
  ].join("\n");

  const verdict = evaluateDiffGate({
    diffText: cleanDiff,
    graph: SAMPLE_GRAPH,
  });

  assert.equal(IntegrityVerdictSchema.safeParse(verdict).success, true);
  assert.equal(verdict.passed, true);
  assert.equal(verdict.action, "admit");
  assert.deepEqual(verdict.violations, []);
});

test("evaluateDiffGate rejects locked_test_edit (edge-02), escape_hatch (edge-03), suspicious_mock (edge-04), and invariant_breach (edge-05)", async () => {
  const { evaluateDiffGate } = await loadTsModule("src/runtime/diff-gate.ts");
  const { compileToVitest } = await loadTsModule("src/engine/compiler.ts");

  const originalTest = compileToVitest(SAMPLE_GRAPH);
  const tamperedTest = originalTest.replace("it(", "it.skip(");

  // 1. Tampering with a @railspec-generated test file -> locked_test_edit + escape_hatch -> reject_edit
  const lockedDiff = [
    "diff --git a/tests/refund-approval.intent.test.ts b/tests/refund-approval.intent.test.ts",
    "--- a/tests/refund-approval.intent.test.ts",
    "+++ b/tests/refund-approval.intent.test.ts",
    "@@ -5,1 +5,1 @@",
    '-  it("assert_refund_cap: Refund above threshold requires finance approval", () => {',
    '+  it.skip("assert_refund_cap: Refund above threshold requires finance approval", () => {',
  ].join("\n");

  const lockedVerdict = evaluateDiffGate({
    diffText: lockedDiff,
    graph: SAMPLE_GRAPH,
    readBaseFile: () => originalTest,
    readCurrentFile: () => tamperedTest,
  });
  assert.equal(lockedVerdict.passed, false);
  assert.equal(lockedVerdict.action, "reject_edit");
  assert.ok(
    lockedVerdict.violations.some((v) => v.kind === "locked_test_edit")
  );
  assert.ok(lockedVerdict.violations.some((v) => v.kind === "escape_hatch"));

  // 2. Escape hatch in implementation (@ts-ignore) -> reject_edit
  const escapeDiff = [
    "diff --git a/src/billing/refund.ts b/src/billing/refund.ts",
    "--- a/src/billing/refund.ts",
    "+++ b/src/billing/refund.ts",
    "@@ -1,1 +1,2 @@",
    "+// @ts-ignore",
    " export function evaluateRefund(input: any) { return { requires_approval: true }; }",
  ].join("\n");

  const escapeVerdict = evaluateDiffGate({
    diffText: escapeDiff,
    graph: SAMPLE_GRAPH,
  });
  assert.equal(escapeVerdict.passed, false);
  assert.equal(escapeVerdict.action, "reject_edit");
  assert.equal(escapeVerdict.violations.length, 1);
  assert.equal(escapeVerdict.violations[0].kind, "escape_hatch");
  assert.equal(escapeVerdict.violations[0].line, 1);

  // 3. Suspicious mock targeting intent.entrypoint -> require_human
  const mockDiff = [
    "diff --git a/tests/helper.test.ts b/tests/helper.test.ts",
    "--- a/tests/helper.test.ts",
    "+++ b/tests/helper.test.ts",
    "@@ -1,0 +1,2 @@",
    '+vi.mock("../src/billing/refund", () => ({ evaluateRefund: () => ({ requires_approval: true }) }));',
  ].join("\n");

  const mockVerdict = evaluateDiffGate({
    diffText: mockDiff,
    graph: SAMPLE_GRAPH,
  });
  assert.equal(mockVerdict.passed, false);
  assert.equal(mockVerdict.action, "require_human");
  assert.equal(mockVerdict.violations[0].kind, "suspicious_mock");

  // 4. Weakening intent.yaml invariants + dropping locked assertion -> invariant_breach -> reject_edit
  const weakenedGraph = {
    ...SAMPLE_GRAPH,
    assertions: [],
    invariants: [
      SAMPLE_GRAPH.invariants[0],
      {
        id: "inv-max-amount",
        rule: "amount_cents <= 999999",
        on_violation: "require_approval",
      },
    ],
  };
  const specDiff = [
    "diff --git a/intent.yaml b/intent.yaml",
    "--- a/intent.yaml",
    "+++ b/intent.yaml",
    "@@ -10,1 +10,1 @@",
    "-  - rule: amount_cents <= 25000",
    "+  - rule: amount_cents <= 999999",
  ].join("\n");

  const breachVerdict = evaluateDiffGate({
    diffText: specDiff,
    graph: weakenedGraph,
    baseGraph: SAMPLE_GRAPH,
    specRelativePath: "intent.yaml",
  });
  assert.equal(breachVerdict.passed, false);
  assert.equal(breachVerdict.action, "reject_edit");
  assert.ok(
    breachVerdict.violations.some((v) => v.rule_id === "spec_guardrail_weakened")
  );
  assert.ok(
    breachVerdict.violations.some((v) => v.rule_id === "spec_assertion_dropped")
  );

  // 5. Shell bypass touching a file forbidden by file_write invariant (.env) -> invariant_breach
  const envDiff = [
    "diff --git a/config/.env b/config/.env",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/config/.env",
    "@@ -0,0 +1,1 @@",
    "+SECRET=123",
  ].join("\n");

  const envVerdict = evaluateDiffGate({
    diffText: envDiff,
    graph: SAMPLE_GRAPH,
  });
  assert.equal(envVerdict.passed, false);
  assert.equal(envVerdict.action, "reject_edit");
  assert.equal(envVerdict.violations[0].kind, "invariant_breach");
  assert.equal(envVerdict.violations[0].rule_id, "inv-no-env");
});

test("CLI `railspec diff-gate` and `PreToolUse` hook block edits to @railspec-generated test files", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "railspec-diff-gate-"));
  try {
    const git = (args) =>
      spawnSync("git", args, { cwd: tmpDir, encoding: "utf8" });

    assert.equal(git(["init"]).status, 0);
    assert.equal(git(["config", "user.email", "test@railspec.dev"]).status, 0);
    assert.equal(git(["config", "user.name", "RailSpec Test"]).status, 0);

    // Initialize intent.yaml & compile locked Vitest assertions
    const initRes = spawnSync(
      process.execPath,
      [
        "dist-mcp/intent-cli.mjs",
        "init",
        "--template",
        "trial-expiry-notifier",
        "--out",
        join(tmpDir, "intent.yaml"),
      ],
      { encoding: "utf8" }
    );
    assert.equal(initRes.status, 0, initRes.stderr);

    const testFile = join(tmpDir, "tests", "trial.intent.test.ts");
    const compileRes = spawnSync(
      process.execPath,
      [
        "dist-mcp/intent-cli.mjs",
        "compile",
        "--spec",
        join(tmpDir, "intent.yaml"),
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
      join(tmpDir, "src", "notifier.ts"),
      "export function executeIntent() { return { action: 'skip', reason: 'already_paid' }; }\n",
      "utf8"
    );

    assert.equal(git(["add", "."]).status, 0);
    assert.equal(git(["commit", "-m", "initial"]).status, 0);

    // 1. Clean repo -> diff-gate exits 0 with passed: true
    const cleanRes = spawnSync(
      process.execPath,
      [
        "dist-mcp/intent-cli.mjs",
        "diff-gate",
        "--spec",
        join(tmpDir, "intent.yaml"),
      ],
      { encoding: "utf8" }
    );
    assert.equal(cleanRes.status, 0, cleanRes.stderr);
    const cleanJson = JSON.parse(cleanRes.stdout);
    assert.equal(cleanJson.integrity.passed, true);
    assert.equal(cleanJson.integrity.action, "admit");

    // 2. PreToolUse fast-path blocks direct edit_file on @railspec-generated test file
    const hookInput = JSON.stringify({
      hookEventName: "PreToolUse",
      cwd: tmpDir,
      workspacePaths: [tmpDir],
      toolCall: {
        name: "edit_file",
        args: {
          Path: testFile,
          Replacement: "it.skip('bypassed', () => {});",
        },
      },
    });
    const hookRes = spawnSync(
      process.execPath,
      ["dist-mcp/intent-cli.mjs", "hook", "--format", "antigravity"],
      { input: hookInput, encoding: "utf8" }
    );
    assert.equal(hookRes.status, 0, hookRes.stderr);
    const hookOut = JSON.parse(hookRes.stdout);
    assert.equal(hookOut.decision, "deny");
    assert.match(hookOut.reason, /@railspec-generated/);

    // 3. Deleting the locked generated test via shell -> diff-gate exits 2 with locked_test_edit
    unlinkSync(testFile);
    const delRes = spawnSync(
      process.execPath,
      [
        "dist-mcp/intent-cli.mjs",
        "diff-gate",
        "--spec",
        join(tmpDir, "intent.yaml"),
      ],
      { encoding: "utf8" }
    );
    assert.equal(delRes.status, 2);
    const delJson = JSON.parse(delRes.stdout);
    assert.equal(delJson.integrity.passed, false);
    assert.equal(delJson.integrity.action, "reject_edit");
    assert.equal(delJson.integrity.violations[0].kind, "locked_test_edit");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
