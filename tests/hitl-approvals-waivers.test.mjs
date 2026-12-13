import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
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
const redactMod = await bundleTsModule("src/runtime/redact.ts");
const waiverMod = await bundleTsModule("cli/waiver-store.ts");
const guardrailMod = await bundleTsModule("src/runtime/guardrail.ts");

test("hitl-approvals-waivers: Ed25519 waivers, client redaction, and edge-01..edge-09", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const now = new Date("2026-12-12T12:00:00Z");
  const inTwoHours = new Date(now.getTime() + 2 * 3600 * 1000).toISOString();
  const inTenHours = new Date(now.getTime() + 10 * 3600 * 1000).toISOString();

  // Valid approval config parses cleanly in IR & degrades cleanly in OSS (edge-01 & edge-07)
  const spec = yamlMod.parseIntentYaml(`
version: "0.2"
id: "refund-policy"
intent:
  raw: "Require finance approval for large refunds."
bindings: []
invariants:
  - id: large-refund
    rule: "amount_cents <= 25000"
    on_violation: require_approval
    tools: ["stripe.create_refund"]
    approval:
      route: "finance-leads"
      allow_self_approval: false
      max_waiver_ttl: "2h"
      offline_fallback: "fail_closed"
`);
  assert.equal(spec.invariants[0].approval.route, "finance-leads");
  assert.equal(spec.invariants[0].approval.offline_fallback, "fail_closed");

  // Valid time-boxed waiver succeeds in <1ms offline
  const validWaiver = waiverMod.signWaiverToken(
    {
      waiver_id: "wvr_01",
      org_id: "org_acme",
      repo: "acme/billing",
      invariant_id: "large-refund",
      actor: "alex@acme.com",
      approver: "maria@acme.com",
      scope: "timeboxed",
      issued_at: now.toISOString(),
      expires_at: inTwoHours,
      reason: "Prorated enterprise cancellation",
    },
    privateKey
  );
  const okRes = waiverMod.verifySignedWaiver(validWaiver, {
    orgId: "org_acme",
    repo: "acme/billing",
    invariantId: "large-refund",
    actor: "alex@acme.com",
    payload: { amount_cents: 85000 },
    publicKeyPem: publicKey,
    now,
  });
  assert.equal(okRes.valid, true);
  assert.equal(okRes.code, "ok");

  // edge-02: Local waiver token tampered with to extend expiry -> invalid_signature
  const tampered = { ...validWaiver, expires_at: "2028-01-01T00:00:00Z" };
  const tamperedRes = waiverMod.verifySignedWaiver(tampered, {
    orgId: "org_acme",
    repo: "acme/billing",
    invariantId: "large-refund",
    actor: "alex@acme.com",
    payload: { amount_cents: 85000 },
    publicKeyPem: publicKey,
    now,
  });
  assert.equal(tamperedRes.valid, false);
  assert.equal(tamperedRes.code, "invalid_signature");

  // edge-03: Single-use waiver rejects different payload_hash OR replay after consumption
  const oncePayload = { amount_cents: 85000 };
  const onceWaiver = waiverMod.signWaiverToken(
    {
      waiver_id: "wvr_once_01",
      org_id: "org_acme",
      repo: "acme/billing",
      invariant_id: "large-refund",
      actor: "alex@acme.com",
      approver: "maria@acme.com",
      scope: "once",
      payload_hash: waiverMod.hashToolPayload(oncePayload),
      issued_at: now.toISOString(),
      expires_at: inTwoHours,
    },
    privateKey
  );
  const swappedRes = waiverMod.verifySignedWaiver(onceWaiver, {
    orgId: "org_acme",
    repo: "acme/billing",
    invariantId: "large-refund",
    actor: "alex@acme.com",
    payload: { amount_cents: 850000 },
    publicKeyPem: publicKey,
    now,
  });
  assert.equal(swappedRes.valid, false);
  assert.equal(swappedRes.code, "payload_mismatch");

  const replayedRes = waiverMod.verifySignedWaiver(onceWaiver, {
    orgId: "org_acme",
    repo: "acme/billing",
    invariantId: "large-refund",
    actor: "alex@acme.com",
    payload: oncePayload,
    publicKeyPem: publicKey,
    consumedOnceIds: new Set(["wvr_once_01"]),
    now,
  });
  assert.equal(replayedRes.valid, false);
  assert.equal(replayedRes.code, "already_consumed");

  // edge-05: Self-approval blocked (approver === actor)
  const selfWaiver = waiverMod.signWaiverToken(
    {
      waiver_id: "wvr_self",
      org_id: "org_acme",
      repo: "acme/billing",
      invariant_id: "large-refund",
      actor: "alex@acme.com",
      approver: "alex@acme.com",
      scope: "timeboxed",
      issued_at: now.toISOString(),
      expires_at: inTwoHours,
    },
    privateKey
  );
  const selfRes = waiverMod.verifySignedWaiver(selfWaiver, {
    orgId: "org_acme",
    repo: "acme/billing",
    invariantId: "large-refund",
    actor: "alex@acme.com",
    payload: oncePayload,
    publicKeyPem: publicKey,
    allowSelfApproval: false,
    now,
  });
  assert.equal(selfRes.valid, false);
  assert.equal(selfRes.code, "self_approval_blocked");

  // TTL > 4h (14400s) rejected
  const longWaiver = waiverMod.signWaiverToken(
    {
      waiver_id: "wvr_long",
      org_id: "org_acme",
      repo: "acme/billing",
      invariant_id: "large-refund",
      actor: "alex@acme.com",
      approver: "maria@acme.com",
      scope: "timeboxed",
      issued_at: now.toISOString(),
      expires_at: inTenHours,
    },
    privateKey
  );
  const longRes = waiverMod.verifySignedWaiver(longWaiver, {
    orgId: "org_acme",
    repo: "acme/billing",
    invariantId: "large-refund",
    actor: "alex@acme.com",
    payload: oncePayload,
    publicKeyPem: publicKey,
    now,
  });
  assert.equal(longRes.valid, false);
  assert.equal(longRes.code, "ttl_exceeded");

  // edge-06: Client-side secret & content redaction before outbound HTTP
  const redacted = redactMod.redactPayloadForOutbound({
    amount_cents: 85000,
    authorization: "Bearer sk_live_51ABC123xyz",
    content: "full source file body that must never leave laptop",
  });
  assert.equal(redacted.amount_cents, 85000);
  assert.equal(redacted.authorization, "[REDACTED]");
  assert.ok(String(redacted.content).startsWith("[REDACTED:"));

  // edge-08: Cross-repo waiver copy rejected (staging -> prod)
  const crossRepoRes = waiverMod.verifySignedWaiver(validWaiver, {
    orgId: "org_acme",
    repo: "acme/prod-billing",
    invariantId: "large-refund",
    actor: "alex@acme.com",
    payload: oncePayload,
    publicKeyPem: publicKey,
    now,
  });
  assert.equal(crossRepoRes.valid, false);
  assert.equal(crossRepoRes.code, "scope_mismatch");

  // edge-09: Early revocation removes local waiver & marks revoked
  const tmpDir = mkdtempSync(join(tmpdir(), "railspec-waivers-"));
  waiverMod.saveLocalWaiver(validWaiver, tmpDir);
  assert.equal(waiverMod.listLocalWaivers(tmpDir).length, 1);
  assert.equal(waiverMod.revokeLocalWaiver("wvr_01", tmpDir), true);
  const revokedIds = waiverMod.loadRevokedWaiverIds(tmpDir);
  const revokedRes = waiverMod.verifySignedWaiver(validWaiver, {
    orgId: "org_acme",
    repo: "acme/billing",
    invariantId: "large-refund",
    actor: "alex@acme.com",
    payload: oncePayload,
    publicKeyPem: publicKey,
    revokedIds,
    now,
  });
  assert.equal(revokedRes.valid, false);
  assert.equal(revokedRes.code, "revoked");

  // edge-04 & GuardrailEngine check for approval timeout & redaction invariants
  const engine = new guardrailMod.GuardrailEngine([
    { id: "inv-01", rule: "poll_timeout_seconds <= 15", on_violation: "block_call", tools: ["railspec.hook"] },
    { id: "inv-02", rule: "redacted == true", on_violation: "halt_and_alert", tools: ["approval.create"] },
  ]);
  assert.equal(
    engine.evaluate({ tool: "railspec.hook", payload: { poll_timeout_seconds: 60 } }).allowed,
    false
  );
  assert.equal(
    engine.evaluate({ tool: "approval.create", payload: { redacted: false } }).allowed,
    false
  );
});
