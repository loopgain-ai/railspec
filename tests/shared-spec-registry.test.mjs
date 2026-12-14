import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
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

const schemaMod = await bundleTsModule("src/ir/schema.ts");
const yamlMod = await bundleTsModule("src/ir/yaml.ts");
const resolverMod = await bundleTsModule("src/ir/resolver.ts");
const driftMod = await bundleTsModule("src/engine/drift.ts");
const registryClientMod = await bundleTsModule("cli/registry-client.ts");

test("shared-spec-registry: edge-01..edge-11 and invariants inv-01..inv-09", async () => {
  // edge-11: kind: "pack" allows omitted intent.raw and binding start/end; kind: "spec" rejects them
  const packYaml = `
version: "0.2"
kind: "pack"
id: "@org/glossary"
bindings:
  - id: active-users
    phrase: active users
    type: query_filter
    schema_ref: db.users.last_login_at
    definition: "last_login_at >= 7d"
invariants:
  - id: inv-01
    rule: "command !invokes 'git push --force'"
    on_violation: block_call
    baseline: true
    tools: ["shell"]
`;
  const parsedPack = yamlMod.parseIntentYaml(packYaml);
  assert.equal(parsedPack.kind, "pack");
  assert.equal(parsedPack.bindings[0].start, undefined);

  const invalidSpecMissingRaw = `
version: "0.2"
id: "my-spec"
bindings:
  - id: bind-1
    phrase: active users
    type: query_filter
    definition: "last_login_at >= 7d"
`;
  assert.throws(
    () => yamlMod.parseIntentYaml(invalidSpecMissingRaw),
    /intent\.raw is required/
  );

  // edge-01: Local binding diverges from inherited org glossary definition -> allow + drift warning
  const localDivergentSpec = yamlMod.parseIntentYaml(`
version: "0.2"
id: "billing-service"
extends:
  - "./packs/glossary.intent.yaml"
intent:
  raw: "Notify active users before trial ends."
bindings:
  - id: bind-1
    phrase: active users
    start: 7
    end: 19
    type: query_filter
    definition: "last_login_at >= 30d"
invariants: []
`);
  const resolvedDivergent = resolverMod.resolveIntentGraph(localDivergentSpec, {
    readLocalFile: (p) => (p === "packs/glossary.intent.yaml" ? packYaml : null),
  });
  assert.equal(resolvedDivergent.glossaryDivergences.length, 1);
  assert.equal(
    resolvedDivergent.glossaryDivergences[0].glossaryQualifiedId,
    "@org/glossary::active-users"
  );
  const divergentDrift = driftMod.detectGraphDrift(localDivergentSpec, {
    resolved: resolvedDivergent,
  });
  assert.equal(divergentDrift.errorCount, 0);
  assert.ok(
    divergentDrift.findings.some((f) => f.id === "glossary-divergence-bind-1")
  );

  // edge-02: Two extended packs share the same local invariant ID inv-01 -> namespace and enforce both (AND)
  const packAYaml = `
version: "0.2"
kind: "pack"
id: "@org/git-safety"
invariants:
  - id: inv-01
    rule: "command !invokes 'git push --force'"
    on_violation: block_call
`;
  const packBYaml = `
version: "0.2"
kind: "pack"
id: "@org/sql-safety"
invariants:
  - id: inv-01
    rule: "tool != 'db.drop_table'"
    on_violation: block_call
`;
  const hashA = registryClientMod.computeSha256Integrity(packAYaml);
  const hashB = registryClientMod.computeSha256Integrity(packBYaml);
  const lockfileAB = {
    lockfileVersion: 1,
    resolvedAt: "2026-12-11T00:00:00Z",
    packages: {
      "@org/git-safety@^1.0.0": {
        id: "@org/git-safety",
        version: "1.0.0",
        integrity: hashA,
        dependencies: [],
      },
      "@org/sql-safety@^1.0.0": {
        id: "@org/sql-safety",
        version: "1.0.0",
        integrity: hashB,
        dependencies: [],
      },
    },
  };
  const multiPackSpec = yamlMod.parseIntentYaml(`
version: "0.2"
id: "service-a"
extends:
  - "@org/git-safety@^1.0.0"
  - "@org/sql-safety@^1.0.0"
intent:
  raw: "Guard service A."
bindings: []
invariants: []
`);
  const resolvedAB = resolverMod.resolveIntentGraph(multiPackSpec, {
    lockfile: lockfileAB,
    sha256: registryClientMod.computeSha256Integrity,
    readCachedPack: (integrity) =>
      integrity === hashA ? packAYaml : integrity === hashB ? packBYaml : null,
  });
  assert.deepEqual(
    resolvedAB.effectiveInvariants.map((i) => i.qualifiedId),
    ["@org/git-safety::inv-01", "@org/sql-safety::inv-01"]
  );

  // edge-03: Locked pack missing from local cache OR fails SHA-256 check -> fail closed (0 network calls)
  assert.throws(
    () =>
      resolverMod.resolveIntentGraph(multiPackSpec, {
        lockfile: lockfileAB,
        sha256: registryClientMod.computeSha256Integrity,
        readCachedPack: () => null,
      }),
    (err) => err.code === "cache_missing" && /npx railspec sync/.test(err.message)
  );
  assert.throws(
    () =>
      resolverMod.resolveIntentGraph(multiPackSpec, {
        lockfile: lockfileAB,
        sha256: registryClientMod.computeSha256Integrity,
        readCachedPack: () => `${packAYaml}\n# tampered`,
      }),
    (err) => err.code === "integrity_mismatch"
  );

  // edge-04: Baseline override with blank reason rejected at schema validation; valid reason emits drift warning
  assert.throws(
    () =>
      yamlMod.parseIntentYaml(`
version: "0.2"
id: "blank-override"
intent:
  raw: "Test blank override."
bindings: []
overrides:
  - target: "@org/glossary::inv-01"
    action: disable
    reason: "   "
`),
    /Override reason must be non-empty/
  );
  const validOverrideSpec = yamlMod.parseIntentYaml(`
version: "0.2"
id: "valid-override"
extends:
  - "./packs/glossary.intent.yaml"
intent:
  raw: "Test valid baseline override."
bindings: []
overrides:
  - target: "@org/glossary::inv-01"
    action: disable
    reason: "Temporary migration script approved by secops"
`);
  const resolvedOverride = resolverMod.resolveIntentGraph(validOverrideSpec, {
    readLocalFile: () => packYaml,
  });
  assert.equal(resolvedOverride.effectiveInvariants.length, 0);
  const overrideDrift = driftMod.detectGraphDrift(validOverrideSpec, {
    resolved: resolvedOverride,
  });
  assert.ok(
    overrideDrift.findings.some(
      (f) => f.id === "baseline-override-@org/glossary::inv-01"
    )
  );

  // edge-05 & inv-01/inv-03: Path traversal blocked & max depth 5 enforced
  const traversalSpec = yamlMod.parseIntentYaml(`
version: "0.2"
id: "traversal-spec"
extends:
  - "../../outside-repo.intent.yaml"
intent:
  raw: "Test traversal."
bindings: []
`);
  assert.throws(
    () =>
      resolverMod.resolveIntentGraph(traversalSpec, {
        readLocalFile: () => packYaml,
      }),
    (err) => err.code === "path_traversal_blocked"
  );

  const makeDepthPack = (n) => `
version: "0.2"
kind: "pack"
id: "pack-${n}"
${n < 7 ? `extends:\n  - "./pack-${n + 1}.intent.yaml"` : ""}
invariants: []
`;
  const deepSpec = yamlMod.parseIntentYaml(`
version: "0.2"
id: "deep-spec"
extends:
  - "./pack-1.intent.yaml"
intent:
  raw: "Test max depth."
bindings: []
`);
  assert.throws(
    () =>
      resolverMod.resolveIntentGraph(deepSpec, {
        readLocalFile: (p) => {
          const m = p.match(/pack-(\d+)\.intent\.yaml$/);
          return m ? makeDepthPack(Number(m[1])) : null;
        },
      }),
    (err) => err.code === "max_depth_exceeded"
  );

  // edge-06: Diamond dependency with incompatible major versions -> fail_sync_version_conflict
  const base1Yaml = `version: "0.2"\nkind: "pack"\nid: "@org/base"\ninvariants: []\n`;
  const base2Yaml = `version: "0.2"\nkind: "pack"\nid: "@org/base"\ndescription: "v2"\ninvariants: []\n`;
  const billingYaml = `version: "0.2"\nkind: "pack"\nid: "@org/billing"\nextends:\n  - "@org/base@^1.0.0"\ninvariants: []\n`;
  const securityYaml = `version: "0.2"\nkind: "pack"\nid: "@org/security"\nextends:\n  - "@org/base@^2.0.0"\ninvariants: []\n`;
  const hBase1 = registryClientMod.computeSha256Integrity(base1Yaml);
  const hBase2 = registryClientMod.computeSha256Integrity(base2Yaml);
  const hBilling = registryClientMod.computeSha256Integrity(billingYaml);
  const hSecurity = registryClientMod.computeSha256Integrity(securityYaml);
  const diamondLock = {
    lockfileVersion: 1,
    resolvedAt: "2026-12-11T00:00:00Z",
    packages: {
      "@org/billing@^1.0.0": { id: "@org/billing", version: "1.0.0", integrity: hBilling, dependencies: ["@org/base@^1.0.0"] },
      "@org/security@^2.0.0": { id: "@org/security", version: "2.0.0", integrity: hSecurity, dependencies: ["@org/base@^2.0.0"] },
      "@org/base@^1.0.0": { id: "@org/base", version: "1.2.0", integrity: hBase1, dependencies: [] },
      "@org/base@^2.0.0": { id: "@org/base", version: "2.0.0", integrity: hBase2, dependencies: [] },
    },
  };
  const diamondSpec = yamlMod.parseIntentYaml(`
version: "0.2"
id: "diamond-spec"
extends:
  - "@org/billing@^1.0.0"
  - "@org/security@^2.0.0"
intent:
  raw: "Diamond conflict."
bindings: []
`);
  assert.throws(
    () =>
      resolverMod.resolveIntentGraph(diamondSpec, {
        lockfile: diamondLock,
        sha256: registryClientMod.computeSha256Integrity,
        readCachedPack: (i) =>
          i === hBilling ? billingYaml : i === hSecurity ? securityYaml : i === hBase1 ? base1Yaml : base2Yaml,
      }),
    (err) => err.code === "diamond_version_conflict"
  );

  // edge-07: Circular extends chain rejected with cycle path
  const cycA = `version: "0.2"\nkind: "pack"\nid: "cyc-a"\nextends:\n  - "./cyc-b.intent.yaml"\ninvariants: []\n`;
  const cycB = `version: "0.2"\nkind: "pack"\nid: "cyc-b"\nextends:\n  - "./cyc-a.intent.yaml"\ninvariants: []\n`;
  const cycRoot = yamlMod.parseIntentYaml(`
version: "0.2"
id: "cyc-root"
extends:
  - "./cyc-a.intent.yaml"
intent:
  raw: "Cycle test."
bindings: []
`);
  assert.throws(
    () =>
      resolverMod.resolveIntentGraph(cycRoot, {
        readLocalFile: (p) => (p === "cyc-a.intent.yaml" ? cycA : cycB),
      }),
    (err) => err.code === "cycle_detected" && err.message.includes("->")
  );

  // edge-08: Dangling override emits fixable drift warning and is pruned by reconcileStructuralDrift
  const danglingSpec = yamlMod.parseIntentYaml(`
version: "0.2"
id: "dangling-spec"
extends:
  - "./packs/glossary.intent.yaml"
intent:
  raw: "Dangling override test."
bindings: []
overrides:
  - target: "@org/glossary::removed-rule"
    action: disable
    reason: "Old exception"
`);
  const resolvedDangling = resolverMod.resolveIntentGraph(danglingSpec, {
    readLocalFile: () => packYaml,
  });
  assert.equal(resolvedDangling.danglingOverrides.length, 1);
  const danglingDrift = driftMod.detectGraphDrift(danglingSpec, {
    resolved: resolvedDangling,
  });
  assert.ok(
    danglingDrift.findings.some(
      (f) => f.id === "dangling-override-@org/glossary::removed-rule" && f.fixable === true
    )
  );
  const fixedDangling = driftMod.reconcileStructuralDrift(
    danglingSpec,
    resolvedDangling
  );
  assert.equal(fixedDangling.fixedCount, 1);
  assert.equal(fixedDangling.graph.overrides, undefined);

  // edge-09: intent.yaml adds a registry pack not in intent.lock.yaml -> fail closed
  const unlockedSpec = yamlMod.parseIntentYaml(`
version: "0.2"
id: "unlocked-spec"
extends:
  - "@org/new-pack@^1.0.0"
intent:
  raw: "Unlocked pack test."
bindings: []
`);
  assert.throws(
    () => resolverMod.resolveIntentGraph(unlockedSpec, { lockfile: null }),
    (err) => err.code === "lockfile_out_of_sync" && /npx railspec sync/.test(err.message)
  );

  // edge-10: Local relative-path extends works directly from disk with NO intent.lock.yaml (CLI e2e)
  const tmpRepo = mkdtempSync(join(tmpdir(), "railspec-m1-local-"));
  mkdirSync(join(tmpRepo, "shared"), { recursive: true });
  writeFileSync(join(tmpRepo, "shared", "base.intent.yaml"), packYaml, "utf8");
  writeFileSync(
    join(tmpRepo, "intent.yaml"),
    `version: "0.2"\nid: "local-monorepo"\nextends:\n  - "./shared/base.intent.yaml"\nintent:\n  raw: "Use local base pack."\nbindings: []\ninvariants: []\n`,
    "utf8"
  );
  const cliGuard = spawnSync(
    "node",
    [
      "dist-mcp/intent-cli.mjs",
      "guard",
      "--spec",
      join(tmpRepo, "intent.yaml"),
      "--tool",
      "run_command",
      "--payload",
      JSON.stringify({ command: "git push --force origin main" }),
    ],
    { encoding: "utf8" }
  );
  assert.equal(cliGuard.status, 2);
  assert.equal(JSON.parse(cliGuard.stdout).allowed, false);

  // inv-06 & inv-07: publish rejects overwrite: true and http:// registry URLs
  assert.throws(
    () => registryClientMod.validateRegistryUrl("http://insecure.example.com"),
    /HTTPS is required/
  );
  await assert.rejects(
    () =>
      registryClientMod.publishPack({
        packPath: join(tmpRepo, "shared", "base.intent.yaml"),
        version: "1.0.0",
        overwrite: true,
      }),
    /immutable/
  );

  // CLI `railspec status --json` reports active features, spec, and offline packs cleanly
  const statusRes = spawnSync(
    "node",
    ["dist-mcp/intent-cli.mjs", "status", "--spec", join(tmpRepo, "intent.yaml"), "--json"],
    { encoding: "utf8", env: { ...process.env, RAILSPEC_TOKEN: "" } }
  );
  assert.equal(statusRes.status, 0, statusRes.stderr);
  const statusJson = JSON.parse(statusRes.stdout);
  assert.equal(statusJson.spec.found, true);
  assert.equal(statusJson.packs.localCount, 1);
  assert.equal(statusJson.packs.resolvedCleanly, true);
  assert.equal(statusJson.features.localGuardrailsAndHooks, true);
});
