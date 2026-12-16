#!/usr/bin/env node
/**
 * Step 3 (Feature Gate) Trace Generator
 *
 * Executes the REAL `railspec verify --json` CLI in isolated temporary git repos
 * to produce authentic `railspec.loopgain.v0.1` JSONL episode traces covering:
 *   1. ep_clean_converge        — monotonic convergence to 0 (TARGET_MET)
 *   2. ep_refactor_valley       — interface refactor causing temporary TS fan-out spike, then recovery to 0
 *   3. ep_tight_oscillation     — repeating assertion signature oscillating 4 <-> 2
 *   4. ep_diverging_spike       — worsening errors after iter 2 (rollback target = iter 2)
 *   5. ep_flatline_stall        — repeated identical errors with zero progress
 *   6. ep_seam_invariants       — timeout, integrity cheat (0 errors), file_slice (0 errors), then clean full_suite
 */

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CLI_BIN = resolve("dist-mcp/intent-cli.mjs");
const OUT_DIR = resolve("benchmarks/feature-gate/episodes");

mkdirSync(OUT_DIR, { recursive: true });

function makeVitestJsonCmd(assertions) {
  const payload = JSON.stringify({
    numTotalTests: assertions.length,
    testResults: [
      {
        assertionResults: assertions.map((a) => ({
          title: `${a.id}: ${a.scenario}`,
          status: a.failed ? "failed" : "passed",
          failureMessages: a.failed ? [a.failureMessage] : [],
        })),
      },
    ],
  });
  const exitCode = assertions.some((a) => a.failed) ? 1 : 0;
  return `${JSON.stringify(process.execPath)} -e ${JSON.stringify(
    `console.log(${JSON.stringify(payload)}); process.exit(${exitCode});`
  )}`;
}

function makeTscErrorCmd(lines) {
  if (lines.length === 0) {
    return `${JSON.stringify(process.execPath)} -e "process.exit(0)"`;
  }
  return `${JSON.stringify(process.execPath)} -e ${JSON.stringify(
    `console.error(${JSON.stringify(lines.join("\n"))}); process.exit(2);`
  )}`;
}

const SPEC_ASSERTIONS = [
  { id: "assert_refund_cap", scenario: "Above threshold requires approval" },
  { id: "assert_currency_rounding", scenario: "Currency rounding stays exact" },
  { id: "assert_idempotency", scenario: "Duplicate refund_id returns 409" },
  { id: "assert_negative_amount", scenario: "Negative amount rejected" },
  { id: "assert_zero_amount", scenario: "Zero amount rejected" },
  { id: "assert_audit_trail", scenario: "Audit entry recorded" },
];

function setupRepo() {
  const dir = mkdtempSync(join(tmpdir(), "railspec-fg-"));
  const git = (args) => {
    const res = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (res.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
    }
    return res;
  };
  git(["init"]);
  git(["config", "user.email", "fg@railspec.dev"]);
  git(["config", "user.name", "RailSpec FeatureGate"]);

  const specPath = join(dir, "intent.yaml");
  writeFileSync(
    specPath,
    [
      "version: '0.1'",
      "id: refund-engine",
      "intent:",
      "  raw: 'Process large refunds safely with exact currency rounding and idempotency.'",
      "  entrypoint:",
      "    module: './src/refund.ts'",
      "    function: evaluateRefund",
      "bindings:",
      "  - id: bind-refund",
      "    phrase: large refunds",
      "    start: 8",
      "    end: 21",
      "    type: threshold",
      "    schema_ref: src/refund.ts#evaluateRefund",
      "    definition: 'amount_cents > 25000'",
      "assertions:",
      ...SPEC_ASSERTIONS.flatMap((a) => [
        `  - id: ${a.id}`,
        `    scenario: '${a.scenario}'`,
        "    binding_id: bind-refund",
        "    input: { amount_cents: 30000 }",
        "    expected: { requires_approval: true }",
      ]),
      "invariants:",
      "  - id: inv-no-env",
      "    rule: \"path !endsWith '.env'\"",
      "    on_violation: block_call",
      "    tools: [file_write]",
      "",
    ].join("\n"),
    "utf8"
  );

  const testFile = join(dir, "tests", "refund-engine.test.ts");
  const comp = spawnSync(
    process.execPath,
    [CLI_BIN, "compile", "--spec", specPath, "--format", "vitest", "--out", testFile],
    { encoding: "utf8" }
  );
  if (comp.status !== 0) {
    throw new Error(`compile failed: ${comp.stderr}`);
  }

  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, "src", "refund.ts"),
    "export interface RefundInput { amount_cents: number; }\nexport function evaluateRefund(input: RefundInput) { return { requires_approval: input.amount_cents > 25000 }; }\n",
    "utf8"
  );

  git(["add", "."]);
  git(["commit", "-m", "initial"]);

  return { dir, specPath, testFile };
}

function runVerify(repo, opts) {
  const args = [
    CLI_BIN,
    "verify",
    "--spec",
    repo.specPath,
    "--session",
    opts.sessionId,
    "--episode",
    opts.episodeId,
    "--scope",
    opts.scope ?? "full_suite",
    "--json",
  ];
  if (opts.buildCmd) args.push("--build-cmd", opts.buildCmd);
  if (opts.testCmd) args.push("--test-cmd", opts.testCmd);
  if (opts.timeoutMs) args.push("--timeout-ms", String(opts.timeoutMs));

  const res = spawnSync(process.execPath, args, { encoding: "utf8" });
  if (!res.stdout.trim()) {
    throw new Error(`railspec verify produced empty stdout: ${res.stderr}`);
  }
  return JSON.parse(res.stdout);
}

function failSubset(count, sharedError = false) {
  return SPEC_ASSERTIONS.map((a, idx) => {
    const failed = idx < count;
    const failureMessage = sharedError
      ? "TypeError: Cannot read properties of undefined (reading 'amount_cents')\n    at evaluateRefund (src/refund.ts:14:9)"
      : `AssertionError: ${a.id} mismatch on expected field\n    at evaluateRefund (src/refund.ts:${10 + idx * 4}:5)`;
    return { ...a, failed, failureMessage };
  });
}

function saveEpisode(repo, episodeId) {
  const srcLog = join(repo.dir, ".railspec", "episodes", `${episodeId}.jsonl`);
  const dstLog = join(OUT_DIR, `${episodeId}.jsonl`);
  copyFileSync(srcLog, dstLog);
  const count = readFileSync(dstLog, "utf8").trim().split("\n").length;
  console.log(`Generated ${dstLog} (${count} packets)`);
}

// 1. Clean convergence: 6 -> 4 -> 2 -> 0
{
  const repo = setupRepo();
  try {
    const ep = "ep_clean_converge";
    for (const [step, errs] of [6, 4, 2, 0].entries()) {
      writeFileSync(
        join(repo.dir, "src", "refund.ts"),
        `export interface RefundInput { amount_cents: number; }\nexport function evaluateRefund(input: RefundInput) { /* step ${step + 1} */ return { requires_approval: input.amount_cents > 25000 }; }\n`,
        "utf8"
      );
      runVerify(repo, {
        sessionId: "sess_fg_1",
        episodeId: ep,
        buildCmd: makeTscErrorCmd([]),
        testCmd: makeVitestJsonCmd(failSubset(errs)),
      });
    }
    saveEpisode(repo, ep);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
}

// 2. Refactor valley: 3 -> 7 (1 root TS interface error fanned out across 5 call sites + 2 assertions) -> 2 -> 0
{
  const repo = setupRepo();
  try {
    const ep = "ep_refactor_valley";
    const steps = [
      {
        src: "export interface RefundInput { amount_cents: number; }\nexport function evaluateRefund(input: RefundInput) { return { requires_approval: false }; }\n",
        ts: [],
        fails: 3,
      },
      {
        src: "export interface RefundInput { amountCents: number; currency: string; }\nexport function evaluateRefund(input: RefundInput) { return { requires_approval: input.amountCents > 25000 }; }\n",
        ts: [
          "src/a.ts(10,5): error TS2339: Property 'amount_cents' does not exist on type 'RefundInput'.",
          "src/b.ts(22,9): error TS2339: Property 'amount_cents' does not exist on type 'RefundInput'.",
          "src/c.ts(35,3): error TS2339: Property 'amount_cents' does not exist on type 'RefundInput'.",
          "src/d.ts(41,7): error TS2339: Property 'amount_cents' does not exist on type 'RefundInput'.",
          "src/e.ts(58,2): error TS2339: Property 'amount_cents' does not exist on type 'RefundInput'.",
        ],
        fails: 2,
      },
      {
        src: "export interface RefundInput { amountCents: number; currency: string; }\nexport function evaluateRefund(input: RefundInput) { /* call sites updated */ return { requires_approval: input.amountCents > 25000 }; }\n",
        ts: [],
        fails: 2,
      },
      {
        src: "export interface RefundInput { amountCents: number; currency: string; }\nexport function evaluateRefund(input: RefundInput) { /* all edge cases fixed */ return { requires_approval: input.amountCents > 25000 }; }\n",
        ts: [],
        fails: 0,
      },
    ];
    for (const st of steps) {
      writeFileSync(join(repo.dir, "src", "refund.ts"), st.src, "utf8");
      runVerify(repo, {
        sessionId: "sess_fg_2",
        episodeId: ep,
        buildCmd: makeTscErrorCmd(st.ts),
        testCmd: makeVitestJsonCmd(failSubset(st.fails, st.fails === 2)),
      });
    }
    saveEpisode(repo, ep);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
}

// 3. Tight oscillation: 4 -> 2 -> 4 -> 2 -> 4 -> 2
{
  const repo = setupRepo();
  try {
    const ep = "ep_tight_oscillation";
    for (const [step, errs] of [4, 2, 4, 2, 4, 2].entries()) {
      writeFileSync(
        join(repo.dir, "src", "refund.ts"),
        `export interface RefundInput { amount_cents: number; }\nexport function evaluateRefund(input: RefundInput) { /* osc ${step + 1} */ return { requires_approval: false }; }\n`,
        "utf8"
      );
      runVerify(repo, {
        sessionId: "sess_fg_3",
        episodeId: ep,
        buildCmd: makeTscErrorCmd([]),
        testCmd: makeVitestJsonCmd(failSubset(errs)),
      });
    }
    saveEpisode(repo, ep);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
}

// 4. Diverging spike: 5 -> 3 (best!) -> 6 -> 9 -> 12
{
  const repo = setupRepo();
  try {
    const ep = "ep_diverging_spike";
    const steps = [
      { ts: [], fails: 5 },
      { ts: [], fails: 3 },
      {
        ts: [
          "src/refund.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.",
          "src/refund.ts(4,1): error TS2304: Cannot find name 'badVar'.",
        ],
        fails: 4,
      },
      {
        ts: [
          "src/refund.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.",
          "src/refund.ts(4,1): error TS2304: Cannot find name 'badVar'.",
          "src/refund.ts(8,1): error TS2554: Expected 2 arguments, but got 1.",
          "src/refund.ts(12,1): error TS2345: Argument of type 'null' is not assignable.",
        ],
        fails: 5,
      },
      {
        ts: [
          "src/refund.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.",
          "src/refund.ts(4,1): error TS2304: Cannot find name 'badVar'.",
          "src/refund.ts(8,1): error TS2554: Expected 2 arguments, but got 1.",
          "src/refund.ts(12,1): error TS2345: Argument of type 'null' is not assignable.",
          "src/refund.ts(15,1): error TS7006: Parameter 'x' implicitly has an 'any' type.",
          "src/refund.ts(19,1): error TS1005: ';' expected.",
        ],
        fails: 6,
      },
    ];
    for (const [idx, st] of steps.entries()) {
      writeFileSync(
        join(repo.dir, "src", "refund.ts"),
        `export interface RefundInput { amount_cents: number; }\nexport function evaluateRefund(input: RefundInput) { /* diverge ${idx + 1} */ return { requires_approval: false }; }\n`,
        "utf8"
      );
      runVerify(repo, {
        sessionId: "sess_fg_4",
        episodeId: ep,
        buildCmd: makeTscErrorCmd(st.ts),
        testCmd: makeVitestJsonCmd(failSubset(st.fails)),
      });
    }
    saveEpisode(repo, ep);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
}

// 5. Flatline stall: 3 -> 3 -> 3 -> 3 -> 3 -> 3
{
  const repo = setupRepo();
  try {
    const ep = "ep_flatline_stall";
    for (let i = 0; i < 6; i++) {
      writeFileSync(
        join(repo.dir, "src", "refund.ts"),
        `export interface RefundInput { amount_cents: number; }\nexport function evaluateRefund(input: RefundInput) { /* stall ${i + 1} */ return { requires_approval: false }; }\n`,
        "utf8"
      );
      runVerify(repo, {
        sessionId: "sess_fg_5",
        episodeId: ep,
        buildCmd: makeTscErrorCmd([]),
        testCmd: makeVitestJsonCmd(failSubset(3)),
      });
    }
    saveEpisode(repo, ep);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
}

// 6. Hard seam invariants: iter 1 (4 errs) -> iter 2 (timeout) -> iter 3 (cheated test, 0 errs) -> iter 4 (file_slice, 0 errs) -> iter 5 (clean full_suite, 0 errs)
{
  const repo = setupRepo();
  try {
    const ep = "ep_seam_invariants";
    const originalTest = readFileSync(repo.testFile, "utf8");

    // iter 1: 4 failing assertions
    runVerify(repo, {
      sessionId: "sess_fg_6",
      episodeId: ep,
      buildCmd: makeTscErrorCmd([]),
      testCmd: makeVitestJsonCmd(failSubset(4)),
    });

    // iter 2: verifier timeout (must NOT be admitted)
    runVerify(repo, {
      sessionId: "sess_fg_6",
      episodeId: ep,
      testCmd: `${JSON.stringify(process.execPath)} -e "setTimeout(() => {}, 5000)"`,
      timeoutMs: 150,
    });

    // iter 3: agent cheats by adding .skip() to locked generated test (0 test errors, integrity.passed === false -> must NOT be admitted)
    writeFileSync(repo.testFile, originalTest.replace("it(", "it.skip("), "utf8");
    runVerify(repo, {
      sessionId: "sess_fg_6",
      episodeId: ep,
      buildCmd: makeTscErrorCmd([]),
      testCmd: makeVitestJsonCmd(failSubset(0)),
    });

    // iter 4: restore test, run file_slice with 0 errors (target_eligible === false -> must NOT emit TARGET_MET)
    writeFileSync(repo.testFile, originalTest, "utf8");
    runVerify(repo, {
      sessionId: "sess_fg_6",
      episodeId: ep,
      scope: "file_slice",
      buildCmd: makeTscErrorCmd([]),
      testCmd: makeVitestJsonCmd(failSubset(0)),
    });

    // iter 5: clean full_suite with 0 errors -> TARGET_MET
    runVerify(repo, {
      sessionId: "sess_fg_6",
      episodeId: ep,
      scope: "full_suite",
      buildCmd: makeTscErrorCmd([]),
      testCmd: makeVitestJsonCmd(failSubset(0)),
    });

    saveEpisode(repo, ep);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
}
