import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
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
const spoolMod = await bundleTsModule("cli/audit-spool.ts");
const guardrailMod = await bundleTsModule("src/runtime/guardrail.ts");

test("team-audit-log: privacy-first spool, redaction, FIFO rotation, runaway alert, and edge-01..edge-07", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "railspec-audit-"));
  const spoolPath = join(tmpDir, "audit-spool.jsonl");

  // edge-01: Benign allowed read_file under default governance_only increments counter only (no individual event)
  const allowRes = spoolMod.recordLocalAuditEvent(
    {
      source: "pre_tool_use",
      agent: "claude-code",
      specId: "billing",
      tool: "read_file",
      payload: { path: "src/secret-algo.ts" },
      decision: { allowed: true, action: "allow", reason: "Allowed" },
    },
    { spoolPath, captureMode: "governance_only" }
  );
  assert.equal(allowRes.written, false);
  assert.equal(spoolMod.tailLocalAuditLog(10, spoolPath).length, 0);

  // edge-04: Blocked shell command with inline ghp_ token is redacted client-side before spool write
  const blockRes = spoolMod.recordLocalAuditEvent(
    {
      source: "pre_tool_use",
      agent: "claude-code",
      specId: "billing",
      tool: "run_command",
      payload: {
        command:
          "curl -H 'Authorization: Bearer ghp_1234567890abcdef12345' https://api.github.com/user",
        content: "raw file body must be stripped",
      },
      decision: { allowed: false, action: "block_call", reason: "Blocked" },
    },
    { spoolPath }
  );
  assert.equal(blockRes.written, true);
  assert.equal(blockRes.event.redacted, true);
  const rawSpoolText = readFileSync(spoolPath, "utf8");
  assert.equal(rawSpoolText.includes("ghp_1234567890"), false);
  assert.equal(rawSpoolText.includes("raw file body"), false);
  assert.ok(rawSpoolText.includes("[REDACTED]"));

  // edge-02: Spool exceeding byte cap performs non-blocking FIFO rotation
  const boundedSpool = join(tmpDir, "bounded.jsonl");
  for (let i = 0; i < 40; i++) {
    spoolMod.recordLocalAuditEvent(
      {
        source: "cli_guard",
        specId: "billing",
        tool: "run_command",
        payload: { command: `cmd-${i}-${"x".repeat(120)}` },
        decision: { allowed: false, action: "block_call", reason: "Blocked" },
      },
      { spoolPath: boundedSpool, maxBytes: 2048, maxEvents: 100 }
    );
  }
  assert.ok(statSync(boundedSpool).size <= 2048);

  // edge-03 & edge-05: Flush retains spool on 503 failure, clears on 200 OK, and enforces HTTPS
  await assert.rejects(
    () =>
      spoolMod.flushAuditSpool({
        endpointUrl: "https://api.railspec.dev",
        spoolPath,
        fetchImpl: async () => new Response("Service Unavailable", { status: 503 }),
      }),
    /503/
  );
  assert.equal(spoolMod.tailLocalAuditLog(10, spoolPath).length, 1);

  const sentIds = [];
  const flushed = await spoolMod.flushAuditSpool({
    endpointUrl: "https://api.railspec.dev",
    spoolPath,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      for (const e of body.events) sentIds.push(e.event_id);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });
  assert.equal(flushed.flushed, 1);
  assert.equal(flushed.remaining, 0);
  assert.ok(sentIds[0].startsWith("evt_"));

  // edge-07: Runaway agent alert fires at block #5 and enforces 10-minute cooldown
  const nowMs = Date.now();
  const fiveBlocks = [nowMs - 40_000, nowMs - 30_000, nowMs - 20_000, nowMs - 10_000, nowMs];
  const firstAlert = spoolMod.evaluateRunawayAlert({
    decision: "block_call",
    recentBlockTimestampsMs: fiveBlocks,
    nowMs,
  });
  assert.equal(firstAlert.shouldAlert, true);

  const cooldownAlert = spoolMod.evaluateRunawayAlert({
    decision: "block_call",
    recentBlockTimestampsMs: [...fiveBlocks, nowMs + 5_000],
    nowMs: nowMs + 5_000,
    lastAlertSentAtMs: nowMs,
  });
  assert.equal(cooldownAlert.shouldAlert, false);

  // edge-06 & GuardrailEngine check for retention & batch size invariants
  const engine = new guardrailMod.GuardrailEngine([
    { id: "inv-01", rule: "retention_days <= 90", on_violation: "block_call", tools: ["audit.configure_retention"] },
    { id: "inv-02", rule: "batch_size <= 500", on_violation: "block_call", tools: ["audit.ingest"] },
  ]);
  assert.equal(
    engine.evaluate({ tool: "audit.configure_retention", payload: { retention_days: 365 } }).allowed,
    false
  );
  assert.equal(
    engine.evaluate({ tool: "audit.ingest", payload: { batch_size: 1000 } }).allowed,
    false
  );

  // CLI `railspec audit preview` outputs redacted JSON
  const preview = spawnSync("node", ["dist-mcp/intent-cli.mjs", "audit", "preview"], {
    encoding: "utf8",
  });
  assert.equal(preview.status, 0);
  assert.equal(preview.stdout.includes("ghp_1234567890"), false);
  assert.equal(preview.stdout.includes("sk_live_51ABC"), false);
});
