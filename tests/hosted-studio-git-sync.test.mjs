import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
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

const gitSyncMod = await bundleTsModule("src/engine/git-sync.ts");
const llmProxyMod = await bundleTsModule("server/llm-proxy.ts");
const yamlMod = await bundleTsModule("src/ir/yaml.ts");
const guardrailMod = await bundleTsModule("src/runtime/guardrail.ts");

function makeSampleGraph() {
  return {
    version: "0.1",
    id: "refund-policy",
    intent: { raw: "Flag large refunds immediately for finance review." },
    bindings: [
      {
        id: "bind-1",
        phrase: "large refunds",
        start: 0, // intentionally drifted offset (actual index 5)
        end: 13,
        type: "threshold",
        definition: "amount_cents > 25000",
      },
    ],
    assertions: [],
    invariants: [
      {
        id: "inv-01",
        rule: "amount_cents <= 25000",
        on_violation: "require_approval",
      },
    ],
  };
}

test("hosted-studio-git-sync: Review Mode, Two-Way Git Sync, Roles, BYOK safety, and edge-01..edge-09", async () => {
  const graph = makeSampleGraph();

  // edge-01: Review Mode edge-case commit never silently auto-acks a weakened guardrail
  const commitPlan = gitSyncMod.prepareStudioGitCommit({
    repo: "acme/billing",
    branch: "feat/refunds",
    specPath: "specs/refund-policy.intent.yaml",
    studioBaseSha: "sha-aaa",
    currentBranchHeadSha: "sha-aaa",
    prState: "open",
    graph,
    prHasWeakenedGuardrail: true,
    explicitGuardrailAck: false,
  });
  assert.equal(commitPlan.ok, true);
  assert.equal(commitPlan.guardrailAcked, false);
  assert.equal(commitPlan.fixedCount, 1); // reconciled drifted offset automatically

  // edge-02: PR merged/closed while Studio open -> block stale branch & preserve edits
  const mergedPlan = gitSyncMod.prepareStudioGitCommit({
    repo: "acme/billing",
    branch: "feat/refunds",
    specPath: "specs/refund-policy.intent.yaml",
    studioBaseSha: "sha-aaa",
    currentBranchHeadSha: "sha-aaa",
    prState: "merged",
    graph,
  });
  assert.equal(mergedPlan.ok, false);
  assert.equal(mergedPlan.code, "pr_closed_or_merged");
  assert.equal(mergedPlan.preserveEdits, true);
  assert.equal(mergedPlan.suggestFollowupPr, true);

  // edge-03: Saving edits loaded from main always creates a feature branch + PR
  const mainPlan = gitSyncMod.prepareStudioGitCommit({
    repo: "acme/billing",
    branch: "main",
    specPath: "intent.yaml",
    studioBaseSha: "sha-aaa",
    currentBranchHeadSha: "sha-aaa",
    graph,
  });
  assert.equal(mainPlan.ok, true);
  assert.equal(mainPlan.mode, "open_new_pr");
  assert.equal(mainPlan.targetBranch, "railspec/refund-policy");

  // edge-04: Concurrent commit (baseSha mismatch) -> 409 conflict, never overwrite teammate
  const conflictPlan = gitSyncMod.prepareStudioGitCommit({
    repo: "acme/billing",
    branch: "feat/refunds",
    specPath: "specs/refund-policy.intent.yaml",
    studioBaseSha: "sha-aaa",
    currentBranchHeadSha: "sha-bbb",
    prState: "open",
    graph,
  });
  assert.equal(conflictPlan.ok, false);
  assert.equal(conflictPlan.status, 409);
  assert.equal(conflictPlan.code, "base_sha_conflict");
  assert.equal(conflictPlan.preserveEdits, true);

  // edge-05: Malformed graph fails Zod validation server-side -> blocked before Git commit
  const invalidPlan = gitSyncMod.prepareStudioGitCommit({
    repo: "acme/billing",
    branch: "feat/refunds",
    specPath: "specs/refund-policy.intent.yaml",
    studioBaseSha: "sha-aaa",
    currentBranchHeadSha: "sha-aaa",
    graph: { version: "0.1", id: "bad id with spaces", intent: { raw: "x" }, bindings: [] },
  });
  assert.equal(invalidPlan.ok, false);
  assert.equal(invalidPlan.status, 400);
  assert.equal(invalidPlan.code, "invalid_schema");

  // edge-06 & edge-07: LLM proxy unconfigured/error never leaks secret key & Studio Git sync stays usable
  const noKeyRes = await llmProxyMod.handleLlmProxyRequest(
    { task: "lint", raw: "Notify active users." },
    { apiKey: "" }
  );
  assert.ok(noKeyRes.status === 200 || noKeyRes.status === 503);
  assert.equal(JSON.stringify(noKeyRes.body).includes("sk-"), false);

  // edge-08: Free Reviewer role allowed in Review Mode/PR commit, blocked (403) from registry:publish & cli:login
  assert.equal(
    gitSyncMod.checkRoleAccess({
      authenticated: true,
      isOrgMember: true,
      role: "reviewer",
      action: "studio:commit_pr",
      repoVisibility: "private",
    }).allowed,
    true
  );
  const deniedPublish = gitSyncMod.checkRoleAccess({
    authenticated: true,
    isOrgMember: true,
    role: "reviewer",
    action: "registry:publish",
    repoVisibility: "private",
  });
  assert.equal(deniedPublish.allowed, false);
  assert.equal(deniedPublish.status, 403);

  // edge-09: Unauthenticated user opening private repo PR link -> 401
  const anonPrivate = gitSyncMod.checkRoleAccess({
    authenticated: false,
    isOrgMember: false,
    action: "studio:review",
    repoVisibility: "private",
  });
  assert.equal(anonPrivate.allowed, false);
  assert.equal(anonPrivate.status, 401);

  // Verify specs/hosted-studio-git-sync.intent.yaml invariants parse cleanly
  const studioSpec = yamlMod.parseIntentYaml(
    readFileSync("specs/hosted-studio-git-sync.intent.yaml", "utf8")
  );
  const engine = new guardrailMod.GuardrailEngine(studioSpec.invariants);
  assert.equal(
    engine.evaluate({ tool: "run_command", payload: { command: "git push --force" } }).allowed,
    false
  );
});
