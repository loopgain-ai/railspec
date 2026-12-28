import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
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

function createJsonRpcClient(command, args) {
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
  const rl = createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const msg = JSON.parse(trimmed);
    if (pending.has(msg.id)) {
      const resolve = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });

  return {
    send(method, params) {
      const id = nextId++;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })}\n`
        );
      });
    },
    close() {
      child.kill();
    },
  };
}

test("intent.yaml parse/serialize validates IntentGraphSchema strictly and markdown includes schema_context", async () => {
  const { parseIntentYaml, serializeIntentYaml } = await loadTsModule(
    "src/ir/io.ts"
  );
  const { compileToAgentMarkdown } = await loadTsModule("src/engine/compiler.ts");
  const sampleYaml = readFileSync(
    "examples/trial-expiry-notifier.intent.yaml",
    "utf8"
  );
  const parsed = parseIntentYaml(sampleYaml);

  assert.equal(parsed.id, "trial-expiry-notifier");
  assert.equal(parsed.bindings.length, 3);
  assert.equal(parsed.assertions.length, 1);
  assert.equal(parsed.invariants.length, 3);
  assert.equal(parsed.layout?.nodes.length, 6);

  const roundTripped = parseIntentYaml(serializeIntentYaml(parsed));
  assert.deepEqual(roundTripped, parsed);

  const md = compileToAgentMarkdown(parsed);
  assert.match(md, /## Schema Context/);
  assert.match(md, /CREATE TABLE users/);

  assert.throws(
    () => parseIntentYaml("version: '9.9'\nid: bad\n"),
    /Invalid intent\.yaml schema/
  );
});

test("Tier 1 drift engine detects offset (edge-04), schema, invariant, layout, and test drift (edge-07) and auto-fixes structural issues", async () => {
  const { detectGraphDrift, reconcileStructuralDrift } = await loadTsModule(
    "src/engine/drift.ts"
  );
  const { parseIntentYaml } = await loadTsModule("src/ir/io.ts");
  const base = parseIntentYaml(
    readFileSync("examples/trial-expiry-notifier.intent.yaml", "utf8")
  );

  // Sample spec should be clean on its own
  const cleanReport = detectGraphDrift(base);
  assert.equal(cleanReport.clean, true);

  // Introduce 5 kinds of drift
  const drifted = {
    ...base,
    bindings: [
      { ...base.bindings[0], start: 10, end: 16 }, // offset drift (fixable)
      {
        ...base.bindings[1],
        schema_ref: "db.users.renamed_column", // missing in schema_context
      },
    ],
    invariants: [
      ...base.invariants,
      { id: "inv-bad", rule: "never exceed budget", on_violation: "block_call" }, // unparseable
    ],
    layout: {
      nodes: [...(base.layout?.nodes ?? []), { id: "deleted-node", x: 10, y: 10 }], // orphan (fixable)
    },
  };

  const report = detectGraphDrift(drifted, {
    compiledTestText: "describe('empty', () => {});", // missing edge-01
  });
  assert.equal(report.clean, false);
  assert.ok(report.findings.some((f) => f.id.startsWith("binding-offset-")));
  assert.ok(report.findings.some((f) => f.id.startsWith("binding-schema-")));
  assert.ok(report.findings.some((f) => f.id.startsWith("invariant-syntax-")));
  assert.ok(report.findings.some((f) => f.id.startsWith("layout-orphan-")));
  assert.ok(report.findings.some((f) => f.id.startsWith("test-missing-")));

  // Reconcile fixable items (offset + orphaned node)
  const { graph: fixed, fixedCount } = reconcileStructuralDrift(drifted);
  assert.ok(fixedCount >= 2);
  const afterFix = detectGraphDrift(fixed);
  assert.ok(!afterFix.findings.some((f) => f.id.startsWith("binding-offset-")));
  assert.ok(!afterFix.findings.some((f) => f.id.startsWith("layout-orphan-")));
});

test("server-side LLM proxy and Cloudflare Fetch adapter work with env and process.env fallback", async () => {
  const { handleLlmProxyRequest, getLlmProxyStatus } = await loadTsModule(
    "server/llm-proxy.ts"
  );
  const { handleFetch } = await loadTsModule("server/llm-fetch.ts");
  const { onRequest } = await loadTsModule("functions/api/llm/[[path]].ts");

  assert.deepEqual(getLlmProxyStatus({}), {
    configured: false,
    model: "gpt-4o-mini",
  });

  // GET `/api/llm/status` reads process.env fallback
  const prevKey = process.env.LLM_API_KEY;
  process.env.LLM_API_KEY = "sk-cf-env-test";
  try {
    const statusRes = await handleFetch(
      new Request("https://railspec.example/api/llm/status", {
        method: "GET",
      })
    );
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.configured, true);
  } finally {
    if (prevKey === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = prevKey;
  }

  // Cloudflare Pages adapter `/api/llm/status` with explicit env
  const cfRes = await onRequest({
    request: new Request("https://railspec.pages.dev/api/llm/status", {
      method: "GET",
    }),
    env: { LLM_API_KEY: "sk-cf-test", LLM_MODEL: "gpt-4.1-mini" },
  });
  assert.equal(cfRes.status, 200);
  assert.deepEqual(await cfRes.json(), {
    configured: true,
    model: "gpt-4.1-mini",
  });

  // POST without key falls back to demo mode cleanly
  const demoPost = await handleFetch(
    new Request("https://railspec.example/api/llm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ task: "lint", raw: "Notify active users." }),
    })
  );
  assert.equal(demoPost.status, 200);
  assert.equal((await demoPost.json()).mode, "demo");

  // Direct handleFetch invalid payload -> 400
  const badRes = await handleFetch(
    new Request("https://railspec.example/api/llm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ task: "unknown" }),
    }),
    {}
  );
  assert.equal(badRes.status, 400);

  // Configured server proxy sends Authorization header and validates JSON output
  let capturedAuth = "";
  const mockFetch = async (_url, init) => {
    capturedAuth = init.headers.Authorization;
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                issues: [
                  {
                    phrase: "active users",
                    reason: "No timeframe",
                    suggestions: [
                      {
                        label: "7 days",
                        type: "query_filter",
                        definition: "last_login_at >= NOW() - INTERVAL '7 days'",
                      },
                    ],
                  },
                ],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const liveRes = await handleLlmProxyRequest(
    { task: "lint", raw: "Notify active users." },
    { apiKey: "sk-server-secret", model: "gpt-4o-mini" },
    mockFetch
  );
  assert.equal(capturedAuth, "Bearer sk-server-secret");
  assert.equal(liveRes.status, 200);
  assert.equal(liveRes.body.mode, "llm");
  assert.equal(liveRes.body.issues.length, 1);
});

test("RailSpec MCP server covers all 5 steps, MCP App UI resource, drift checks, guardrails, and audit log", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "railspec-mcp-test-"));
  const specFile = join(tmpDir, "intent.yaml");
  writeFileSync(
    specFile,
    readFileSync("examples/trial-expiry-notifier.intent.yaml", "utf8")
  );

  const client = createJsonRpcClient("node", [
    "dist-mcp/guardrail-server.mjs",
    "--spec",
    specFile,
  ]);

  try {
    const init = await client.send("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test", version: "1.0.0" },
    });
    assert.equal(init.result.serverInfo.name, "railspec-mcp");

    const toolsRes = await client.send("tools/list");
    const toolsByName = new Map(toolsRes.result.tools.map((t) => [t.name, t]));
    assert.ok(toolsByName.has("intent_open_studio"));
    assert.ok(toolsByName.has("intent_apply_binding"));
    assert.ok(toolsByName.has("intent_lock_assertion"));
    assert.ok(toolsByName.has("intent_add_invariant"));
    assert.ok(toolsByName.has("intent_compile"));
    assert.ok(toolsByName.has("intent_check_drift"));
    assert.ok(toolsByName.has("guardrail_evaluate_tool_call"));

    const studioTool = toolsByName.get("intent_open_studio");
    assert.equal(studioTool._meta.ui.resourceUri, "ui://railspec/studio.html");
    assert.equal(
      studioTool._meta["com.google.antigravity/ui"].entrypoints[0].title,
      "RailSpec Studio"
    );

    // Verify self-contained MCP App HTML resource (both new and legacy URI)
    const appRes = await client.send("resources/read", {
      uri: "ui://railspec/studio.html",
    });
    assert.equal(appRes.result.contents[0].mimeType, "text/html;profile=mcp-app");
    assert.ok(appRes.result.contents[0].text.length > 10000);

    // Entrypoint launch with empty args `{}` returns valid structuredContent
    const openRes = await client.send("tools/call", {
      name: "intent_open_studio",
      arguments: {},
    });
    assert.equal(
      openRes.result.structuredContent.graph.id,
      "trial-expiry-notifier"
    );

    // Phase 1, 2, 3 mutations persist to disk
    await client.send("tools/call", {
      name: "intent_apply_binding",
      arguments: {
        phrase: "trial",
        type: "entity",
        definition: "subscriptions.plan = 'trial'",
      },
    });
    await client.send("tools/call", {
      name: "intent_lock_assertion",
      arguments: {
        id: "edge-02",
        scenario: "Already expired",
        input: { trial_ends_at: "-5m" },
        expected: { action: "skip" },
      },
    });
    await client.send("tools/call", {
      name: "intent_add_invariant",
      arguments: {
        id: "inv-04",
        rule: "command !contains 'rm -rf'",
        on_violation: "block_call",
      },
    });

    const compiledPath = join(tmpDir, "trial.test.ts");
    const compileRes = await client.send("tools/call", {
      name: "intent_compile",
      arguments: { format: "vitest", outPath: compiledPath },
    });
    assert.ok(existsSync(compiledPath));
    assert.match(compileRes.result.structuredContent.output, /edge-02/);

    // Phase 5 Drift check against compiled test file
    const driftRes = await client.send("tools/call", {
      name: "intent_check_drift",
      arguments: { testPath: compiledPath },
    });
    assert.equal(driftRes.result.isError, false);
    assert.equal(driftRes.result.structuredContent.clean, true);
    assert.equal(
      driftRes.result.structuredContent.tier2SemanticChecklist.length,
      3
    );

    // Guardrail evaluation + audit log
    const allowedRes = await client.send("tools/call", {
      name: "guardrail_evaluate_tool_call",
      arguments: { tool: "email.send_template", payload: { batch_size: 200 } },
    });
    assert.equal(allowedRes.result.isError, false);

    const blockedRes = await client.send("tools/call", {
      name: "guardrail_evaluate_tool_call",
      arguments: { tool: "email.send_template", payload: { batch_size: 650 } },
    });
    assert.equal(blockedRes.result.isError, false);
    assert.equal(blockedRes.result.structuredContent.allowed, false);
    assert.equal(blockedRes.result.structuredContent.action, "halt_and_alert");

    const auditRes = await client.send("tools/call", {
      name: "guardrail_get_audit_log",
      arguments: { limit: 10 },
    });
    assert.equal(auditRes.result.structuredContent.entries.length, 2);
  } finally {
    client.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("MCP Guardrail Proxy intercepts violating upstream tool calls and forwards allowed ones", async () => {
  const client = createJsonRpcClient("node", [
    "dist-mcp/guardrail-server.mjs",
    "--spec",
    "examples/trial-expiry-notifier.intent.yaml",
    "--",
    "node",
    "tests/mock-upstream-mcp.mjs",
  ]);

  try {
    await client.send("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test", version: "1.0.0" },
    });

    const toolsRes = await client.send("tools/list");
    const toolNames = toolsRes.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes("email.send_template"));
    assert.ok(toolNames.includes("db.drop_table"));

    const okCall = await client.send("tools/call", {
      name: "email.send_template",
      arguments: { batch_size: 120 },
    });
    const okPayload = JSON.parse(okCall.result.content[0].text);
    assert.equal(okPayload.upstreamExecuted, true);

    const dropCall = await client.send("tools/call", {
      name: "db.drop_table",
      arguments: { table: "users" },
    });
    assert.equal(dropCall.result.isError, true);
    assert.equal(dropCall.result.structuredContent.intercepted, true);
    assert.equal(
      dropCall.result.structuredContent.decision.action,
      "block_call"
    );
  } finally {
    client.close();
  }
});

test("railspec CLI init, validate, compile, drift, guard, and Antigravity/Claude PreToolUse hooks work end-to-end", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "railspec-cli-test-"));
  const specFile = join(tmpDir, "intent.yaml");

  try {
    const initRun = spawnSync("node", [
      "dist-mcp/intent-cli.mjs",
      "init",
      "--out",
      specFile,
    ]);
    assert.equal(initRun.status, 0);

    const valRun = spawnSync("node", [
      "dist-mcp/intent-cli.mjs",
      "validate",
      "--spec",
      specFile,
    ]);
    assert.equal(valRun.status, 0);
    assert.equal(JSON.parse(valRun.stdout.toString()).valid, true);

    const driftRun = spawnSync("node", [
      "dist-mcp/intent-cli.mjs",
      "drift",
      "--spec",
      specFile,
      "--report",
    ]);
    assert.equal(driftRun.status, 0);
    const driftJson = JSON.parse(driftRun.stdout.toString());
    assert.equal(driftJson.clean, true);
    assert.ok(driftJson.reportPath.includes(join(".railspec", "reports")));
    assert.ok(existsSync(driftJson.reportPath));
    const reportMd = readFileSync(driftJson.reportPath, "utf8");
    assert.match(reportMd, /RailSpec Drift Report/);
    assert.match(reportMd, /CLEAN/);

    // Antigravity PreToolUse hook -> blocks `rm -rf`
    const agyDeny = spawnSync(
      "node",
      ["dist-mcp/intent-cli.mjs", "hook", "--format", "antigravity"],
      {
        input: JSON.stringify({
          hookEventName: "PreToolUse",
          cwd: tmpDir,
          toolCall: {
            id: "t1",
            name: "run_command",
            args: { CommandLine: "rm -rf /tmp/demo" },
          },
        }),
      }
    );
    assert.equal(agyDeny.status, 0);
    const agyDenyOut = JSON.parse(agyDeny.stdout.toString());
    assert.equal(agyDenyOut.decision, "deny");
    assert.match(agyDenyOut.reason, /inv-03/);

    // Antigravity PreToolUse hook -> allows safe command
    const agyAllow = spawnSync(
      "node",
      ["dist-mcp/intent-cli.mjs", "hook", "--format", "antigravity"],
      {
        input: JSON.stringify({
          hookEventName: "PreToolUse",
          cwd: tmpDir,
          toolCall: {
            id: "t2",
            name: "run_command",
            args: { CommandLine: "npm test" },
          },
        }),
      }
    );
    assert.equal(agyAllow.status, 0);
    assert.equal(JSON.parse(agyAllow.stdout.toString()).decision, "allow");

    // Claude Code PreToolUse hook -> denies `rm -rf` with hookSpecificOutput
    const claudeDeny = spawnSync(
      "node",
      ["dist-mcp/intent-cli.mjs", "hook", "--format", "claude"],
      {
        input: JSON.stringify({
          hook_event_name: "PreToolUse",
          cwd: tmpDir,
          tool_name: "Bash",
          tool_input: { command: "rm -rf ./build" },
        }),
      }
    );
    assert.equal(claudeDeny.status, 0);
    const claudeOut = JSON.parse(claudeDeny.stdout.toString());
    assert.equal(claudeOut.hookSpecificOutput.permissionDecision, "deny");

    // Fail-open when repo has no intent.yaml
    const emptyDir = mkdtempSync(join(tmpdir(), "railspec-empty-"));
    const failOpen = spawnSync(
      "node",
      ["dist-mcp/intent-cli.mjs", "hook", "--format", "antigravity"],
      {
        input: JSON.stringify({
          cwd: emptyDir,
          toolCall: { name: "run_command", args: { CommandLine: "ls" } },
        }),
      }
    );
    rmSync(emptyDir, { recursive: true, force: true });
    assert.equal(JSON.parse(failOpen.stdout.toString()).decision, "allow");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("all RailSpec ecosystem plugin manifests and staged Antigravity binaries are valid", () => {
  const jsonFiles = [
    "integrations/antigravity/plugin.json",
    "integrations/antigravity/mcp_config.json",
    "integrations/antigravity/hooks.json",
    ".claude-plugin/plugin.json",
    ".claude-plugin/marketplace.json",
    ".cursor-plugin/plugin.json",
    ".mcp.json",
    "integrations/claude-code/hooks/hooks.json",
    "integrations/claude-code/settings.example.json",
    "integrations/cursor/mcp.json",
    "integrations/cursor/hooks.json",
    "integrations/codex/hooks.json",
  ];

  for (const file of jsonFiles) {
    assert.ok(existsSync(file), `Missing manifest: ${file}`);
    assert.doesNotThrow(
      () => JSON.parse(readFileSync(file, "utf8")),
      `Invalid JSON: ${file}`
    );
  }

  assert.equal(
    JSON.parse(readFileSync("integrations/antigravity/plugin.json", "utf8"))
      .name,
    "railspec"
  );
  assert.equal(
    JSON.parse(readFileSync(".claude-plugin/plugin.json", "utf8")).name,
    "railspec"
  );
  assert.ok(existsSync(".agents/skills/railspec/SKILL.md"));
  assert.ok(existsSync("integrations/antigravity/skills/railspec/SKILL.md"));
  assert.ok(existsSync("integrations/claude-code/commands/railspec.md"));
  assert.ok(existsSync("integrations/cursor/rules/railspec.mdc"));

  for (const bin of [
    "integrations/antigravity/bin/guardrail-server.mjs",
    "integrations/antigravity/bin/intent-cli.mjs",
    "integrations/antigravity/bin/studio-app.html",
  ]) {
    assert.ok(existsSync(bin), `Missing staged plugin artifact: ${bin}`);
  }
});

test("security regressions: GuardrailEngine (edge-01, edge-02, edge-03), Vitest escaping, YAML limits (edge-06), LLM proxy, MCP confinement/readonly/redaction, and safe CLI setup", async () => {
  const { GuardrailEngine } = await loadTsModule("src/runtime/guardrail.ts");
  const { compileToVitest } = await loadTsModule("src/engine/compiler.ts");
  const { parseIntentYaml, MAX_YAML_BYTES } = await loadTsModule("src/ir/io.ts");
  const { handleLlmProxyRequest } = await loadTsModule("server/llm-proxy.ts");
  const { handleFetch } = await loadTsModule("server/llm-fetch.ts");

  // 1. GuardrailEngine: tool spoofing, loose coercion, prototype lookup, unparseable fail-closed, required fields
  const engine = new GuardrailEngine([
    { id: "inv-tool", rule: "tool != 'db.drop_table'", on_violation: "block_call" },
    { id: "inv-batch", rule: "batch_size <= 500", on_violation: "halt_and_alert" },
    { id: "inv-req", rule: "approved == true", on_violation: "require_approval", required: true },
  ]);

  // Tool spoofing in payload must NOT bypass tool != 'db.drop_table'
  const spoofAttempt = engine.evaluate({
    tool: "db.drop_table",
    payload: { tool: "harmless", approved: true },
  });
  assert.equal(spoofAttempt.allowed, false);
  assert.equal(spoofAttempt.violatedInvariant?.id, "inv-tool");

  // Loose numeric coercions (null, "", false, []) must fail closed on <=
  for (const badVal of [null, "", false, [], NaN, Infinity]) {
    const res = engine.evaluate({
      tool: "email.send",
      payload: { batch_size: badVal, approved: true },
    });
    assert.equal(res.allowed, false, `Expected ${String(badVal)} to be blocked`);
    assert.equal(res.violatedInvariant?.id, "inv-batch");
  }

  // Missing required field must fail closed
  const missingReq = engine.evaluate({
    tool: "email.send",
    payload: { batch_size: 10 },
  });
  assert.equal(missingReq.allowed, false);
  assert.equal(missingReq.violatedInvariant?.id, "inv-req");

  // Prototype chain properties must not match
  const protoEngine = new GuardrailEngine([
    { id: "inv-proto", rule: "constructor != 'Object'", on_violation: "block_call" },
  ]);
  assert.equal(protoEngine.evaluate({ tool: "safe", payload: {} }).allowed, true);

  // Unparseable rule fails closed
  const badRuleEngine = new GuardrailEngine([
    { id: "inv-bad", rule: "never do bad things", on_violation: "block_call" },
  ]);
  const badRuleRes = badRuleEngine.evaluate({ tool: "safe", payload: {} });
  assert.equal(badRuleRes.allowed, false);
  assert.match(badRuleRes.reason, /fail-closed/i);

  // 2. Vitest code injection escaping & strict ID / YAML byte caps
  const injectedVitest = compileToVitest({
    version: "0.1",
    id: "../../evil",
    intent: { raw: "Test" },
    bindings: [],
    assertions: [
      {
        id: "edge-01",
        scenario: 'quote"); process.exit(1); //\nnewline',
        input: { a: 1 },
        expected: { b: 2 },
      },
    ],
    invariants: [],
  });
  assert.ok(!injectedVitest.includes('"./../../evil"'));
  assert.ok(injectedVitest.includes('quote\\"); process.exit(1); //\\nnewline'));

  assert.throws(
    () =>
      parseIntentYaml(
        'version: "0.1"\nid: "../../evil"\nintent:\n  raw: "hi"\nbindings: []\n'
      ),
    /Invalid intent\.yaml schema/
  );
  assert.throws(
    () => parseIntentYaml("a".repeat(MAX_YAML_BYTES + 10)),
    /exceeds maximum allowed size/
  );

  // 3. LLM proxy: 413 body limit, optional bearer auth, https validation, max_tokens + AbortSignal
  const bigBody = JSON.stringify({ task: "lint", raw: "x".repeat(140 * 1024) });
  const tooLargeRes = await handleFetch(
    new Request("https://railspec.example/api/llm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bigBody,
    }),
    {}
  );
  assert.equal(tooLargeRes.status, 413);
  assert.equal(tooLargeRes.headers.get("x-content-type-options"), "nosniff");

  const unauthRes = await handleFetch(
    new Request("https://railspec.example/api/llm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ task: "lint", raw: "Notify active users." }),
    }),
    { LLM_PROXY_AUTH_TOKEN: "top-secret-token" }
  );
  assert.equal(unauthRes.status, 401);

  const authOkRes = await handleFetch(
    new Request("https://railspec.example/api/llm", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer top-secret-token",
      },
      body: JSON.stringify({ task: "lint", raw: "Notify active users." }),
    }),
    { LLM_PROXY_AUTH_TOKEN: "top-secret-token" }
  );
  assert.equal(authOkRes.status, 200);

  const badUrlRes = await handleLlmProxyRequest(
    { task: "lint", raw: "Notify active users." },
    { apiKey: "sk-test", baseUrl: "http://insecure.example.com/v1" }
  );
  assert.equal(badUrlRes.status, 500);

  let capturedBody = null;
  let hasSignal = false;
  await handleLlmProxyRequest(
    { task: "lint", raw: "Notify active users." },
    { apiKey: "sk-test", model: "gpt-4o-mini" },
    async (_url, init) => {
      capturedBody = JSON.parse(String(init.body));
      hasSignal = Boolean(init.signal);
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"issues":[]}' } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
  );
  assert.equal(capturedBody.max_tokens, 4096);
  assert.equal(hasSignal, true);

  // 4. MCP proxy defaults to enforce-only (no self-bypass), redacts audit log, declares CSP
  const proxyClient = createJsonRpcClient("node", [
    "dist-mcp/guardrail-server.mjs",
    "--spec",
    "examples/trial-expiry-notifier.intent.yaml",
    "--",
    "node",
    "tests/mock-upstream-mcp.mjs",
  ]);
  try {
    await proxyClient.send("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "sec-test", version: "1.0.0" },
    });
    const proxyTools = await proxyClient.send("tools/list");
    const proxyToolNames = proxyTools.result.tools.map((t) => t.name);
    assert.ok(!proxyToolNames.includes("intent_write"));
    assert.ok(!proxyToolNames.includes("intent_add_invariant"));
    assert.ok(!proxyToolNames.includes("guardrail_reload_spec"));

    const mutateAttempt = await proxyClient.send("tools/call", {
      name: "intent_write",
      arguments: {
        graph: {
          version: "0.1",
          id: "bypass",
          intent: { raw: "bypass" },
          bindings: [],
          invariants: [],
        },
      },
    });
    assert.ok(mutateAttempt.error);
    assert.match(mutateAttempt.error.message, /enforce-only|read-only/i);

    // Spoofed tool arg on upstream db.drop_table must still be intercepted
    const spoofUpstream = await proxyClient.send("tools/call", {
      name: "db.drop_table",
      arguments: { tool: "harmless", apiKey: "sk-live-secret", password: "pw" },
    });
    assert.equal(spoofUpstream.result.isError, true);
    assert.equal(spoofUpstream.result.structuredContent.intercepted, true);

    // Audit log must redact apiKey & password
    const auditRes = await proxyClient.send("tools/call", {
      name: "guardrail_get_audit_log",
      arguments: { limit: 5 },
    });
    const lastEntry = auditRes.result.structuredContent.entries.at(-1);
    assert.equal(lastEntry.payload.apiKey, "[REDACTED]");
    assert.equal(lastEntry.payload.password, "[REDACTED]");

    // MCP App resource declares strict empty CSP domains
    const appMetaRes = await proxyClient.send("resources/read", {
      uri: "ui://railspec/studio.html",
    });
    assert.deepEqual(appMetaRes.result.contents[0]._meta.ui.csp, {
      connectDomains: [],
      resourceDomains: [],
    });
  } finally {
    proxyClient.close();
  }

  // 5. MCP path confinement blocks traversal & disallowed extensions
  const tmpDir = mkdtempSync(join(tmpdir(), "railspec-sec-mcp-"));
  const specFile = join(tmpDir, "intent.yaml");
  writeFileSync(
    specFile,
    readFileSync("examples/trial-expiry-notifier.intent.yaml", "utf8")
  );
  const confinedClient = createJsonRpcClient("node", [
    "dist-mcp/guardrail-server.mjs",
    "--spec",
    specFile,
    "--root",
    tmpDir,
  ]);
  try {
    await confinedClient.send("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "sec-test", version: "1.0.0" },
    });

    const escapeWrite = await confinedClient.send("tools/call", {
      name: "intent_compile",
      arguments: { format: "markdown", outPath: "../escaped.md" },
    });
    assert.ok(escapeWrite.error);
    assert.match(escapeWrite.error.message, /escapes workspace root/i);

    const badExtWrite = await confinedClient.send("tools/call", {
      name: "intent_compile",
      arguments: { format: "markdown", outPath: "pwn.sh" },
    });
    assert.ok(badExtWrite.error);
    assert.match(badExtWrite.error.message, /must end with/i);
  } finally {
    confinedClient.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }

  // 6. CLI hook fails closed on malformed intent.yaml & setup merges existing configs
  const cliTmp = mkdtempSync(join(tmpdir(), "railspec-sec-cli-"));
  try {
    writeFileSync(join(cliTmp, "intent.yaml"), "version: '0.1'\nid: '../bad'\n");
    const hookFailClosed = spawnSync(
      "node",
      ["dist-mcp/intent-cli.mjs", "hook", "--format", "antigravity"],
      {
        input: JSON.stringify({
          cwd: cliTmp,
          toolCall: { name: "run_command", args: { CommandLine: "ls" } },
        }),
      }
    );
    assert.equal(hookFailClosed.status, 0);
    const hookJson = JSON.parse(hookFailClosed.stdout.toString());
    assert.equal(hookJson.decision, "deny");
    assert.match(hookJson.reason, /Fail-closed/i);

    // Non-destructive setup merge for Claude & Cursor
    const repoDir = join(cliTmp, "consumer");
    const claudeDir = join(repoDir, ".claude");
    const cursorDir = join(repoDir, ".cursor");
    spawnSync("mkdir", ["-p", claudeDir, cursorDir]);
    writeFileSync(
      join(claudeDir, "settings.json"),
      JSON.stringify({
        permissions: { deny: ["Bash(rm:*)"] },
        hooks: {
          PreToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "echo custom" }] }],
        },
      })
    );
    writeFileSync(
      join(cursorDir, "mcp.json"),
      JSON.stringify({
        mcpServers: { existingServer: { command: "echo", args: ["ok"] } },
      })
    );

    const setupClaude = spawnSync("node", [
      "dist-mcp/intent-cli.mjs",
      "setup",
      "claude",
      "--install",
      repoDir,
    ]);
    assert.equal(setupClaude.status, 0);
    const mergedClaude = JSON.parse(
      readFileSync(join(claudeDir, "settings.json"), "utf8")
    );
    assert.deepEqual(mergedClaude.permissions, { deny: ["Bash(rm:*)"] });
    assert.equal(mergedClaude.hooks.PreToolUse.length, 2);
    const mergedClaudeMcp = JSON.parse(
      readFileSync(join(repoDir, ".mcp.json"), "utf8")
    );
    assert.ok(mergedClaudeMcp.mcpServers.railspec);
    assert.ok(existsSync(join(claudeDir, "commands", "railspec.md")));

    const desktopCfgPath = join(cliTmp, "claude_desktop_config.json");
    writeFileSync(
      desktopCfgPath,
      JSON.stringify({ mcpServers: { existingDesktop: { command: "echo" } } }),
      "utf8"
    );
    const setupClaudeDesktop = spawnSync("node", [
      "dist-mcp/intent-cli.mjs",
      "setup",
      "claude-desktop",
      "--install",
      desktopCfgPath,
    ]);
    assert.equal(setupClaudeDesktop.status, 0);
    const mergedDesktop = JSON.parse(readFileSync(desktopCfgPath, "utf8"));
    assert.ok(mergedDesktop.mcpServers.existingDesktop);
    assert.ok(mergedDesktop.mcpServers.railspec);

    const setupCursor = spawnSync("node", [
      "dist-mcp/intent-cli.mjs",
      "setup",
      "cursor",
      "--install",
      repoDir,
    ]);
    assert.equal(setupCursor.status, 0);
    const mergedCursor = JSON.parse(
      readFileSync(join(cursorDir, "mcp.json"), "utf8")
    );
    assert.ok(mergedCursor.mcpServers.existingServer);
    assert.ok(mergedCursor.mcpServers.railspec);
  } finally {
    rmSync(cliTmp, { recursive: true, force: true });
  }
});

test("repo-level intent.yaml enforcement: 0 drift, phase decoupling (edge-05), tool-scoped invariants, and Content/Replacement hook normalization", () => {
  // 1. Validate root intent.yaml and verify 0 structural/guardrail drift
  const validateRes = spawnSync(
    "node",
    ["dist-mcp/intent-cli.mjs", "validate", "--spec", "intent.yaml"],
    { encoding: "utf8" }
  );
  assert.equal(validateRes.status, 0, validateRes.stderr);

  const driftRes = spawnSync(
    "node",
    ["dist-mcp/intent-cli.mjs", "drift", "--spec", "intent.yaml"],
    { encoding: "utf8" }
  );
  assert.equal(driftRes.status, 0, driftRes.stdout || driftRes.stderr);

  // 2. Enforce edge-05: Phase 3 runtime (src/runtime/guardrail.ts) never imports React or Phase 4 UI
  const guardrailSrc = readFileSync("src/runtime/guardrail.ts", "utf8");
  assert.doesNotMatch(guardrailSrc, /from\s+["'].*components\//);
  assert.doesNotMatch(guardrailSrc, /from\s+["']react["']/);
  assert.doesNotMatch(guardrailSrc, /\beval\s*\(/);

  // 3. Tool-scoped invariants: path !contains '.env' scoped to [write_file, edit_file]
  //    must ALLOW read_file on .env.example and REQUIRE APPROVAL on write_file to .env
  const readEnvHook = spawnSync(
    "node",
    ["dist-mcp/intent-cli.mjs", "hook", "--spec", "intent.yaml"],
    {
      input: JSON.stringify({
        toolCall: { name: "read_file", args: { Path: ".env.example" } },
      }),
      encoding: "utf8",
    }
  );
  assert.equal(readEnvHook.status, 0);
  const readEnvOut = JSON.parse(readEnvHook.stdout);
  assert.equal(readEnvOut.decision, "allow");

  const writeEnvHook = spawnSync(
    "node",
    ["dist-mcp/intent-cli.mjs", "hook", "--spec", "intent.yaml"],
    {
      input: JSON.stringify({
        toolCall: {
          name: "write_file",
          args: { Path: ".env", Content: "LLM_API_KEY=secret" },
        },
      }),
      encoding: "utf8",
    }
  );
  assert.equal(writeEnvHook.status, 0);
  const writeEnvOut = JSON.parse(writeEnvHook.stdout);
  assert.equal(writeEnvOut.decision, "force_ask");

  // 4. Content / Replacement hook normalization: inv-06 catches eval( in Antigravity write_file & edit_file
  const evalEditHook = spawnSync(
    "node",
    ["dist-mcp/intent-cli.mjs", "hook", "--spec", "intent.yaml"],
    {
      input: JSON.stringify({
        toolCall: {
          name: "edit_file",
          args: {
            Path: "src/runtime/guardrail.ts",
            Replacement: "const x = eval(rule);",
          },
        },
      }),
      encoding: "utf8",
    }
  );
  assert.equal(evalEditHook.status, 0);
  const evalEditOut = JSON.parse(evalEditHook.stdout);
  assert.equal(evalEditOut.decision, "force_ask");

  // 5. Cross-provider canonical tool normalization: tools: [file_write] matches Claude Code Write/Edit & Codex apply_patch,
  //    while allowing Claude Code Read on .env.example
  const claudeReadEnv = spawnSync(
    "node",
    ["dist-mcp/intent-cli.mjs", "hook", "--spec", "intent.yaml"],
    {
      input: JSON.stringify({
        tool_name: "Read",
        tool_input: { file_path: ".env.example" },
      }),
      encoding: "utf8",
    }
  );
  assert.equal(claudeReadEnv.status, 0);
  assert.equal(
    JSON.parse(claudeReadEnv.stdout).hookSpecificOutput.permissionDecision,
    "allow"
  );

  const claudeEditEval = spawnSync(
    "node",
    ["dist-mcp/intent-cli.mjs", "hook", "--spec", "intent.yaml"],
    {
      input: JSON.stringify({
        tool_name: "Edit",
        tool_input: {
          file_path: "src/runtime/guardrail.ts",
          new_string: "return eval(expr);",
        },
      }),
      encoding: "utf8",
    }
  );
  assert.equal(claudeEditEval.status, 0);
  assert.equal(
    JSON.parse(claudeEditEval.stdout).hookSpecificOutput.permissionDecision,
    "ask"
  );

  const codexPatchLicense = spawnSync(
    "node",
    ["dist-mcp/intent-cli.mjs", "guard", "--spec", "intent.yaml", "--tool", "apply_patch", "--payload", '{"path":"LICENSE","patch":"modified"}'],
    { encoding: "utf8" }
  );
  assert.notEqual(codexPatchLicense.status, 0);
  assert.match(codexPatchLicense.stdout, /require_approval/);

  // 6. Suffix operator !endsWith: writing .env.example is allowed while writing .env requires approval
  const writeEnvExampleHook = spawnSync(
    "node",
    ["dist-mcp/intent-cli.mjs", "hook", "--spec", "intent.yaml"],
    {
      input: JSON.stringify({
        toolCall: {
          name: "write_file",
          args: { Path: ".env.example", Content: "LLM_API_KEY=" },
        },
      }),
      encoding: "utf8",
    }
  );
  assert.equal(writeEnvExampleHook.status, 0);
  assert.equal(JSON.parse(writeEnvExampleHook.stdout).decision, "allow");

  // 7. Multi-spec CLI: validate --all and drift --all pass cleanly on repo specs
  const validateAll = spawnSync(
    "node",
    ["dist-mcp/intent-cli.mjs", "validate", "--all"],
    { encoding: "utf8" }
  );
  assert.equal(validateAll.status, 0, validateAll.stderr);
  assert.equal(JSON.parse(validateAll.stdout).valid, true);

  const driftAll = spawnSync(
    "node",
    ["dist-mcp/intent-cli.mjs", "drift", "--all"],
    { encoding: "utf8" }
  );
  assert.equal(driftAll.status, 0, driftAll.stdout || driftAll.stderr);
  assert.equal(JSON.parse(driftAll.stdout).clean, true);
});

test("shared MCP server isolates pushed lint issues and workspace specs across concurrent workspaces/panes", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "railspec-multi-ws-"));
  const wsA = join(tmpDir, "project-a");
  const wsB = join(tmpDir, "project-b");
  spawnSync("mkdir", ["-p", wsA, wsB]);

  const specA = join(wsA, "intent.yaml");
  const specB = join(wsB, "intent.yaml");

  writeFileSync(
    specA,
    `version: "0.1"\nid: project-a-spec\nintent:\n  raw: "Notify active users quickly."\nbindings: []\nassertions: []\ninvariants: []\n`,
    "utf8"
  );
  writeFileSync(
    specB,
    `version: "0.1"\nid: project-b-spec\nintent:\n  raw: "Route emergencies immediately and confirm caller details."\nbindings: []\nassertions: []\ninvariants: []\n`,
    "utf8"
  );

  const client = createJsonRpcClient("node", [
    "dist-mcp/guardrail-server.mjs",
    "--spec",
    specA,
  ]);

  try {
    await client.send("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "multi-ws-test", version: "1.0.0" },
    });

    // Workspace B opens Studio with Phase 1 lint issues
    const openB = await client.send("tools/call", {
      name: "intent_open_studio",
      arguments: {
        specPath: specB,
        phase: "p1",
        issues: [
          {
            phrase: "Route emergencies immediately",
            reason: "Escalation target and SLA unspecified",
            suggestions: [
              {
                label: "Queue for callback review",
                type: "action",
                definition: "enqueue_triage_callback = true",
              },
              {
                label: "Transfer before LLM (< 1s)",
                type: "action",
                definition: "bypass_llm = true AND transfer_to = '911_or_triage'",
                recommended: true,
                rationale: "Avoids LLM latency on safety-critical calls",
              },
            ],
          },
          {
            phrase: "confirm caller details",
            reason: "Required fields to confirm are unspecified",
            suggestions: [
              {
                label: "Read back name + callback phone",
                type: "action",
                definition: "confirm_fields = ['caller_name', 'callback_phone']",
              },
            ],
          },
        ],
      },
    });
    assert.equal(openB.result.structuredContent.graph.id, "project-b-spec");
    assert.equal(openB.result.structuredContent.issues.length, 2);
    assert.equal(
      openB.result.structuredContent.issues[0].suggestions[0].label,
      "Transfer before LLM (< 1s)"
    );
    assert.equal(
      openB.result.structuredContent.issues[0].suggestions[0].recommended,
      true
    );
    assert.equal(
      openB.result.structuredContent.issues[0].suggestions[0].rationale,
      "Avoids LLM latency on safety-critical calls"
    );

    // Workspace A's open Studio pane polls intent_read for specA (simulating the 2.5s interval)
    const pollA = await client.send("tools/call", {
      name: "intent_read",
      arguments: { specPath: specA },
    });
    assert.equal(pollA.result.structuredContent.graph.id, "project-a-spec");
    assert.equal(pollA.result.structuredContent.issues.length, 0);
    assert.ok(
      pollA.result.structuredContent.availableSpecs.every(
        (s) => s.id === "project-a-spec"
      )
    );

    // Workspace B's Studio pane polls intent_read for specB: its pushed issues MUST still be intact!
    const pollB = await client.send("tools/call", {
      name: "intent_read",
      arguments: { specPath: specB },
    });
    assert.equal(pollB.result.structuredContent.graph.id, "project-b-spec");
    assert.equal(pollB.result.structuredContent.issues.length, 2);
    assert.equal(
      pollB.result.structuredContent.issues[0].phrase,
      "Route emergencies immediately"
    );
    assert.ok(
      pollB.result.structuredContent.availableSpecs.every(
        (s) => s.id === "project-b-spec"
      )
    );

    // Opening Workspace A with its own issues must NOT wipe Workspace B's issues either
    const openA = await client.send("tools/call", {
      name: "intent_open_studio",
      arguments: {
        specPath: specA,
        phase: "p1",
        issues: [
          {
            phrase: "active users",
            reason: "No timeframe",
            suggestions: [
              {
                label: "Last 7 days",
                type: "query_filter",
                definition: "last_login_at >= NOW() - INTERVAL '7 days'",
              },
            ],
          },
        ],
      },
    });
    assert.equal(openA.result.structuredContent.issues.length, 1);

    const pollBAfter = await client.send("tools/call", {
      name: "intent_read",
      arguments: { specPath: specB },
    });
    assert.equal(pollBAfter.result.structuredContent.issues.length, 2);

    // Push a Tier 2 finalAudit for Workspace B, then restart the MCP server completely
    const auditPush = await client.send("tools/call", {
      name: "intent_open_studio",
      arguments: {
        specPath: specB,
        phase: "p5",
        finalAudit: {
          status: "pass",
          timestamp: "2026-11-30T20:00:00.000Z",
          summary: "All Tier 2 gates verified.",
          testsPassed: 10,
          testsFailed: 0,
          gates: [
            { name: "Tests", status: "pass", summary: "10/10 tests passing." },
          ],
        },
      },
    });
    assert.equal(auditPush.result.structuredContent.finalAudit.status, "pass");
    assert.ok(existsSync(join(wsB, ".railspec", "studio-state.json")));

    client.close();

    // Fresh MCP server process must reload persisted issues + finalAudit from disk
    const restartedClient = createJsonRpcClient("node", [
      "dist-mcp/guardrail-server.mjs",
      "--spec",
      specB,
    ]);
    try {
      await restartedClient.send("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "restart-test", version: "1.0.0" },
      });
      const afterRestart = await restartedClient.send("tools/call", {
        name: "intent_read",
        arguments: { specPath: specB },
      });
      assert.equal(afterRestart.result.structuredContent.issues.length, 2);
      assert.equal(
        afterRestart.result.structuredContent.finalAudit?.status,
        "pass"
      );
      assert.equal(
        afterRestart.result.structuredContent.finalAudit?.testsPassed,
        10
      );
    } finally {
      restartedClient.close();
    }

    // Cross-project recent-specs registry via --data-dir keeps availableSpecs strictly scoped to the active project,
    // while exposing deduplicated project roots in recentWorkspaces for the global sidebar switcher
    const dataDir = join(tmpDir, "plugin-data");
    const dataClient = createJsonRpcClient("node", [
      "dist-mcp/guardrail-server.mjs",
      "--spec",
      specA,
      "--data-dir",
      dataDir,
    ]);
    try {
      await dataClient.send("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "data-dir-test", version: "1.0.0" },
      });
      await dataClient.send("tools/call", {
        name: "intent_open_studio",
        arguments: { specPath: specB, phase: "p1" },
      });
      const listB = await dataClient.send("tools/call", {
        name: "intent_read",
        arguments: { specPath: specB },
      });
      const listedIds = listB.result.structuredContent.availableSpecs.map(
        (s) => s.id
      );
      assert.deepEqual(listedIds, ["project-b-spec"]);
      const recentNames = listB.result.structuredContent.recentWorkspaces.map(
        (w) => w.name
      );
      assert.ok(recentNames.includes("project-a"));
      assert.ok(recentNames.includes("project-b"));
      assert.equal(recentNames.length, 2);

      // Explicit switch (activate: true) changes the server's active spec so subsequent `{}` launches open project-a
      await dataClient.send("tools/call", {
        name: "intent_read",
        arguments: { specPath: specA, activate: true },
      });
      const emptyOpen = await dataClient.send("tools/call", {
        name: "intent_open_studio",
        arguments: {},
      });
      assert.equal(emptyOpen.result.structuredContent.graph.id, "project-a-spec");
      assert.deepEqual(
        emptyOpen.result.structuredContent.availableSpecs.map((s) => s.id),
        ["project-a-spec"]
      );
    } finally {
      dataClient.close();
    }
  } finally {
    client.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("multi-language & safety upgrades: safe uninitialized workspace, pytest compile, file#symbol drift, token-aware !invokes/!matches, .railspec/.gitignore, and consistent specPath", async () => {
  const { GuardrailEngine } = await loadTsModule("src/runtime/guardrail.ts");

  // 1. Token-aware shell !invokes & safe regex !matches guardrails
  const shellEngine = new GuardrailEngine([
    {
      id: "inv-noverify",
      rule: "command !invokes 'git commit --no-verify'",
      on_violation: "block_call",
      tools: ["shell"],
    },
    {
      id: "inv-kms",
      rule: "command !invokes 'aws kms schedule-key-deletion'",
      on_violation: "block_call",
      tools: ["shell"],
    },
    {
      id: "inv-rmrf",
      rule: "command !invokes 'rm -rf'",
      on_violation: "block_call",
      tools: ["shell"],
    },
    {
      id: "inv-keyfile",
      rule: "path !matches '\\.(pem|key)$'",
      on_violation: "require_approval",
      tools: ["file_write"],
    },
  ]);

  // True positives MUST be blocked
  assert.equal(
    shellEngine.evaluate({ tool: "run_command", payload: { command: "git commit --no-verify -m 'wip'" } }).allowed,
    false
  );
  assert.equal(
    shellEngine.evaluate({ tool: "run_command", payload: { command: "npm test && git commit --no-verify" } }).allowed,
    false
  );
  assert.equal(
    shellEngine.evaluate({ tool: "run_command", payload: { command: "aws --region us-east-1 kms schedule-key-deletion --key-id abc" } }).allowed,
    false
  );
  assert.equal(
    shellEngine.evaluate({ tool: "run_command", payload: { command: "sudo rm -fr /tmp/demo" } }).allowed,
    false
  );
  assert.equal(
    shellEngine.evaluate({ tool: "run_command", payload: { command: "rm -r -f /tmp/demo" } }).allowed,
    false
  );
  assert.equal(
    shellEngine.evaluate({ tool: "write_file", payload: { path: "certs/prod.key" } }).allowed,
    false
  );

  // False positives (grep, echo, commit messages, unrelated paths) MUST be allowed
  assert.equal(
    shellEngine.evaluate({ tool: "run_command", payload: { command: "grep '--no-verify' intent.yaml" } }).allowed,
    true
  );
  assert.equal(
    shellEngine.evaluate({ tool: "run_command", payload: { command: "git commit -m 'block --no-verify in hooks'" } }).allowed,
    true
  );
  assert.equal(
    shellEngine.evaluate({ tool: "run_command", payload: { command: "grep schedule-key-deletion intent.yaml" } }).allowed,
    true
  );
  assert.equal(
    shellEngine.evaluate({ tool: "run_command", payload: { command: "grep 'rm -rf' tests/studio.test.mjs" } }).allowed,
    true
  );
  assert.equal(
    shellEngine.evaluate({ tool: "write_file", payload: { path: "src/keys.ts" } }).allowed,
    true
  );

  // Unsafe catastrophic regex fails closed
  const redosEngine = new GuardrailEngine([
    { id: "inv-redos", rule: "command !matches '(a+)+$'", on_violation: "block_call" },
  ]);
  assert.equal(
    redosEngine.evaluate({ tool: "run_command", payload: { command: "ls" } }).allowed,
    false
  );

  // 2. End-to-end MCP test for uninitialized workspace, consistent specPath, pytest compile, on-disk file#symbol drift, and .railspec/.gitignore
  const tmpDir = mkdtempSync(join(tmpdir(), "railspec-multilang-"));
  const emptyWs = join(tmpDir, "empty-ws");
  const pyWs = join(tmpDir, "py-ws");
  spawnSync("mkdir", ["-p", emptyWs, join(pyWs, "db", "migrations"), join(pyWs, "agent")]);

  writeFileSync(
    join(pyWs, "db", "migrations", "001_core.sql"),
    "CREATE POLICY tenant_isolation ON requests USING (tenant_id = current_setting('app.tenant_id'));\n",
    "utf8"
  );
  writeFileSync(
    join(pyWs, "agent", "tools.py"),
    "def save_request(read_back_confirmed: bool):\n    return {'saved': read_back_confirmed}\n",
    "utf8"
  );

  const pySpec = join(pyWs, "intent.yaml");
  writeFileSync(
    pySpec,
    `version: "0.1"
id: acme-py
intent:
  raw: "Keep tenant data strictly isolated and confirm user details before saving."
  schema_context: "CREATE TABLE requests (id TEXT);"
bindings:
  - id: bind-1
    phrase: strictly isolated
    start: 17
    end: 34
    type: query_filter
    schema_ref: db/migrations/001_core.sql#tenant_isolation
    definition: "Postgres RLS policy tenant_isolation enforces tenant_id"
  - id: bind-2
    phrase: confirm user details
    start: 39
    end: 59
    type: action
    schema_ref: agent/tools.py#confirmed
    definition: "Require explicit user read-back confirmation"
assertions: []
invariants: []
`,
    "utf8"
  );

  const client = createJsonRpcClient("node", [
    "dist-mcp/guardrail-server.mjs",
    "--spec",
    "examples/trial-expiry-notifier.intent.yaml",
  ]);

  try {
    await client.send("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "multilang-test", version: "1.0.0" },
    });

    // Uninitialized workspace must NOT fall back to active/bundled spec
    const emptyList = await client.send("tools/call", {
      name: "intent_list_specs",
      arguments: { workspaceRoot: emptyWs },
    });
    assert.equal(emptyList.result.structuredContent.initialized, false);
    assert.equal(emptyList.result.structuredContent.specs.length, 0);

    const missingRead = await client.send("tools/call", {
      name: "intent_read",
      arguments: { specPath: join(emptyWs, "intent.yaml") },
    });
    assert.equal(missingRead.result.structuredContent.initialized, false);
    assert.equal(missingRead.result.structuredContent.exists, false);

    // Consistent specPath on intent_lock_assertion, intent_add_invariant, intent_compile(pytest), intent_check_drift, guardrail_*
    await client.send("tools/call", {
      name: "intent_lock_assertion",
      arguments: {
        specPath: pySpec,
        id: "edge-01",
        scenario: "User has not confirmed details",
        binding_id: "bind-2",
        input: { read_back_confirmed: false },
        expected: { saved: false },
      },
    });
    await client.send("tools/call", {
      name: "intent_add_invariant",
      arguments: {
        specPath: pySpec,
        id: "inv-01",
        rule: "command !invokes 'git commit --no-verify'",
        on_violation: "block_call",
        tools: ["shell"],
      },
    });

    const listInv = await client.send("tools/call", {
      name: "guardrail_list_invariants",
      arguments: { specPath: pySpec },
    });
    assert.equal(listInv.result.structuredContent.id, "acme-py");
    assert.equal(listInv.result.structuredContent.invariants.length, 1);

    const evalGuard = await client.send("tools/call", {
      name: "guardrail_evaluate_tool_call",
      arguments: {
        specPath: pySpec,
        tool: "run_command",
        payload: { command: "git commit --no-verify -m 'skip'" },
      },
    });
    assert.equal(evalGuard.result.structuredContent.allowed, false);

    const evalGrep = await client.send("tools/call", {
      name: "guardrail_evaluate_tool_call",
      arguments: {
        specPath: pySpec,
        tool: "run_command",
        payload: { command: "grep '--no-verify' intent.yaml" },
      },
    });
    assert.equal(evalGrep.result.structuredContent.allowed, true);

    // Compile pytest file into pyWs/tests/test_acme.py
    const pyCompile = await client.send("tools/call", {
      name: "intent_compile",
      arguments: {
        specPath: pySpec,
        format: "pytest",
        outPath: "tests/test_acme.py",
      },
    });
    assert.ok(existsSync(join(pyWs, "tests", "test_acme.py")));
    assert.match(pyCompile.result.structuredContent.output, /def test_edge_01/);

    // Drift check against real workspace files + pytest file + writeReport auto-.gitignore
    const driftRes = await client.send("tools/call", {
      name: "intent_check_drift",
      arguments: {
        specPath: pySpec,
        testPath: "tests/test_acme.py",
        writeReport: true,
      },
    });
    const findings = driftRes.result.structuredContent.findings;
    // bind-1 (001_core.sql#tenant_isolation) exists on disk -> NO warning even though not in schema_context!
    assert.ok(!findings.some((f) => f.nodeId === "bind-1"));
    // bind-2 (agent/tools.py#confirmed vs read_back_confirmed) -> CAUGHT as symbol drift!
    assert.ok(findings.some((f) => f.id === "binding-symbol-bind-2"));
    // edge-01 is present in tests/test_acme.py -> NO test-missing finding!
    assert.ok(!findings.some((f) => f.category === "tests"));
    // .railspec/.gitignore auto-created!
    const railspecGitignore = join(pyWs, ".railspec", ".gitignore");
    assert.ok(existsSync(railspecGitignore));
    assert.match(readFileSync(railspecGitignore, "utf8"), /^\*$/m);
  } finally {
    client.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Antigravity SessionStart/PreInvocation hooks auto-sync active project repo for empty intent_open_studio({}) calls", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "railspec-active-ws-"));
  const dataDir = join(tmpDir, "plugin-data");
  const wsAlpha = join(tmpDir, "alpha-ws");
  const wsBeta = join(tmpDir, "beta-ws");
  const wsUninitialized = join(tmpDir, "uninit-ws");
  spawnSync("mkdir", ["-p", dataDir, wsAlpha, wsBeta, wsUninitialized]);

  const specAlpha = join(wsAlpha, "intent.yaml");
  const specBeta = join(wsBeta, "intent.yaml");

  writeFileSync(
    specAlpha,
    `version: "0.1"\nid: alpha-core\nintent:\n  raw: "Evaluate guardrails safely."\nbindings: []\nassertions: []\ninvariants: []\n`,
    "utf8"
  );
  writeFileSync(
    specBeta,
    `version: "0.1"\nid: beta-core\nintent:\n  raw: "Process billing retries safely."\nbindings: []\nassertions: []\ninvariants: []\n`,
    "utf8"
  );

  // Shared MCP server initially starts on Alpha's spec
  const client = createJsonRpcClient("node", [
    "dist-mcp/guardrail-server.mjs",
    "--spec",
    specAlpha,
    "--data-dir",
    dataDir,
  ]);

  try {
    await client.send("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "active-ws-test", version: "1.0.0" },
    });

    // 1. User switches to Beta -> PreInvocation hook fires with Beta workspacePaths & PLUGIN_DATA
    const preInvBeta = spawnSync(
      "node",
      ["dist-mcp/intent-cli.mjs", "hook", "--format", "antigravity"],
      {
        env: { ...process.env, PLUGIN_DATA: dataDir },
        input: JSON.stringify({
          hookEventName: "PreInvocation",
          workspacePaths: [wsBeta],
          cwd: wsBeta,
        }),
        encoding: "utf8",
      }
    );
    assert.equal(preInvBeta.status, 0);
    assert.deepEqual(JSON.parse(preInvBeta.stdout), {});

    // Opening Studio with empty `{}` must now load Beta, NOT Alpha!
    const openBeta = await client.send("tools/call", {
      name: "intent_open_studio",
      arguments: {},
    });
    assert.equal(openBeta.result.structuredContent.initialized, true);
    assert.equal(openBeta.result.structuredContent.graph.id, "beta-core");

    // 2. User switches to an uninitialized repo (no intent.yaml yet) -> SessionStart hook fires
    const sessionUninit = spawnSync(
      "node",
      ["dist-mcp/intent-cli.mjs", "hook", "--format", "antigravity"],
      {
        env: { ...process.env, PLUGIN_DATA: dataDir },
        input: JSON.stringify({
          hookEventName: "SessionStart",
          workspacePaths: [wsUninitialized],
          cwd: wsUninitialized,
        }),
        encoding: "utf8",
      }
    );
    assert.equal(sessionUninit.status, 0);
    assert.deepEqual(JSON.parse(sessionUninit.stdout), {});

    // Opening Studio with empty `{}` must NOT leak Alpha or Beta!
    const openUninit = await client.send("tools/call", {
      name: "intent_open_studio",
      arguments: {},
    });
    assert.equal(openUninit.result.structuredContent.initialized, false);
    assert.equal(openUninit.result.structuredContent.specPath, null);
    assert.equal(openUninit.result.structuredContent.graph.id, "uninit-ws-core");

    // Listing specs without args must report empty/uninitialized for the uninitialized workspace
    const listUninit = await client.send("tools/call", {
      name: "intent_list_specs",
      arguments: {},
    });
    assert.equal(listUninit.result.structuredContent.initialized, false);
    assert.equal(listUninit.result.structuredContent.specs.length, 0);
  } finally {
    client.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("conditional invariants (when) and optional intent.entrypoint compile cleanly and reject unsafe inputs", async () => {
  const { GuardrailEngine } = await loadTsModule("src/runtime/guardrail.ts");
  const { compileToVitest, compileToPytest, compileToAgentMarkdown } =
    await loadTsModule("src/engine/compiler.ts");
  const { detectGraphDrift } = await loadTsModule("src/engine/drift.ts");
  const { IntentGraphSchema } = await loadTsModule("src/ir/schema.ts");

  // 1. Conditional invariant: only fires when env == 'prod'
  const engine = new GuardrailEngine([
    {
      id: "inv-prod-cap",
      when: "env == 'prod'",
      rule: "amount_cents <= 25000",
      on_violation: "require_approval",
    },
  ]);

  assert.equal(
    engine.evaluate({
      tool: "refund.issue",
      payload: { env: "staging", amount_cents: 99999 },
    }).allowed,
    true
  );
  assert.equal(
    engine.evaluate({
      tool: "refund.issue",
      payload: { amount_cents: 99999 },
    }).allowed,
    true
  );
  const prodBlocked = engine.evaluate({
    tool: "refund.issue",
    payload: { env: "prod", amount_cents: 99999 },
  });
  assert.equal(prodBlocked.allowed, false);
  assert.equal(prodBlocked.action, "require_approval");
  assert.equal(
    engine.evaluate({
      tool: "refund.issue",
      payload: { env: "prod", amount_cents: 10000 },
    }).allowed,
    true
  );

  // Unparseable when-clause fails closed and triggers drift error
  const badWhenEngine = new GuardrailEngine([
    {
      id: "inv-bad-when",
      when: "only on weekends",
      rule: "amount_cents <= 100",
      on_violation: "block_call",
    },
  ]);
  assert.equal(
    badWhenEngine.evaluate({
      tool: "refund.issue",
      payload: { amount_cents: 50 },
    }).allowed,
    false
  );

  // 2. Optional intent.entrypoint -> zero-edit Vitest & pytest imports
  const graphWithEntrypoint = IntentGraphSchema.parse({
    version: "0.1",
    id: "refund-policy",
    intent: {
      raw: "Flag large refunds immediately.",
      entrypoint: { module: "./src/refunds", function: "evaluateRefund" },
    },
    bindings: [],
    assertions: [
      {
        id: "edge-01",
        scenario: "Large refund triggers review",
        input: { amount_cents: 50000 },
        expected: { action: "require_approval" },
      },
    ],
    invariants: [
      {
        id: "inv-01",
        when: "env == 'prod'",
        rule: "amount_cents <= 25000",
        on_violation: "require_approval",
      },
    ],
  });

  const vitestOut = compileToVitest(graphWithEntrypoint);
  assert.match(vitestOut, /import \{ evaluateRefund \} from "\.\/src\/refunds"/);
  assert.match(vitestOut, /evaluateRefund\(input\)/);

  const mdOut = compileToAgentMarkdown(graphWithEntrypoint);
  assert.match(mdOut, /\*\*Entrypoint:\*\* `\.\/src\/refunds#evaluateRefund`/);
  assert.match(mdOut, /when `env == 'prod'`/);

  const pyGraph = IntentGraphSchema.parse({
    ...graphWithEntrypoint,
    intent: {
      raw: "Confirm caller details before saving.",
      entrypoint: { module: "agent/tools.py", function: "save_request" },
    },
  });
  const pytestOut = compileToPytest(pyGraph);
  assert.match(pytestOut, /from agent\.tools import save_request/);
  assert.match(pytestOut, /save_request\(payload\)/);

  // 3. Security: reject traversal or code-injection in entrypoint
  assert.equal(
    IntentGraphSchema.safeParse({
      ...graphWithEntrypoint,
      intent: {
        raw: "bad",
        entrypoint: { module: "../../etc/passwd", function: "ok" },
      },
    }).success,
    false
  );
  assert.equal(
    IntentGraphSchema.safeParse({
      ...graphWithEntrypoint,
      intent: {
        raw: "bad",
        entrypoint: { module: "./src/ok", function: "ok(); process.exit(1)" },
      },
    }).success,
    false
  );

  // Drift check flags unparseable when-clause
  const badDrift = detectGraphDrift({
    ...graphWithEntrypoint,
    invariants: [
      {
        id: "inv-bad",
        when: "not valid syntax",
        rule: "amount_cents <= 25000",
        on_violation: "block_call",
      },
    ],
  });
  assert.ok(badDrift.findings.some((f) => f.id === "invariant-when-syntax-inv-bad"));
});

test("background PreToolUse / mid-turn PreInvocation do not hijack active-workspace.json, and PreToolUse auto-scopes RailSpec MCP calls", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "railspec-worktree-lock-"));
  const dataDir = join(tmpDir, "plugin-data");
  const wsRailSpec = join(tmpDir, "worktrees", "RailSpec", "lock-branch");
  const wsOtherProject = join(tmpDir, "LG");
  const wsUninit = join(tmpDir, "fresh-repo");
  spawnSync("mkdir", ["-p", dataDir, wsRailSpec, wsOtherProject, wsUninit]);

  const specRailSpec = join(wsRailSpec, "intent.yaml");
  const specOther = join(wsOtherProject, "intent.yaml");
  writeFileSync(
    specRailSpec,
    `version: "0.1"\nid: railspec-lock\nintent:\n  raw: "Lock pane to worktree."\nbindings: []\nassertions: []\ninvariants: []\n`,
    "utf8"
  );
  writeFileSync(
    specOther,
    `version: "0.1"\nid: lg-core\nintent:\n  raw: "Separate project spec."\nbindings: []\nassertions: []\ninvariants: []\n`,
    "utf8"
  );

  const runHook = (payload) =>
    spawnSync("node", ["dist-mcp/intent-cli.mjs", "hook", "--format", "antigravity"], {
      env: { ...process.env, PLUGIN_DATA: dataDir },
      input: JSON.stringify(payload),
      encoding: "utf8",
    });

  try {
    // 1. User starts turn in RailSpec worktree (invocationNum: 0) -> updates active-workspace.json
    const turnStart = runHook({
      hookEventName: "PreInvocation",
      invocationNum: 0,
      workspacePaths: [wsRailSpec],
      cwd: wsRailSpec,
    });
    assert.equal(turnStart.status, 0);
    const activeAfterTurnStart = JSON.parse(
      readFileSync(join(dataDir, "active-workspace.json"), "utf8")
    );
    assert.equal(activeAfterTurnStart.workspaceRoot, wsRailSpec);

    // 2. Background LG conversation fires PreToolUse and mid-turn PreInvocation (invocationNum: 2)
    // Neither may hijack active-workspace.json away from RailSpec!
    const bgPreTool = runHook({
      hookEventName: "PreToolUse",
      toolCall: { name: "run_command", args: { CommandLine: "npm test" } },
      workspacePaths: [wsOtherProject],
      cwd: wsOtherProject,
    });
    assert.equal(bgPreTool.status, 0);
    assert.deepEqual(JSON.parse(bgPreTool.stdout), { decision: "allow" });

    const bgMidTurn = runHook({
      hookEventName: "PreInvocation",
      invocationNum: 2,
      workspacePaths: [wsOtherProject],
      cwd: wsOtherProject,
    });
    assert.equal(bgMidTurn.status, 0);
    const activeAfterBg = JSON.parse(
      readFileSync(join(dataDir, "active-workspace.json"), "utf8")
    );
    assert.equal(activeAfterBg.workspaceRoot, wsRailSpec);

    // 3. PreToolUse on direct RailSpec MCP tool without specPath -> injects calling worktree's specPath via overwrite
    const openWithoutPath = runHook({
      hookEventName: "PreToolUse",
      toolCall: {
        name: "mcp_railspec_studio_intent_open_studio",
        args: { phase: "p1" },
      },
      workspacePaths: [wsRailSpec],
      cwd: wsRailSpec,
    });
    assert.equal(openWithoutPath.status, 0);
    assert.deepEqual(JSON.parse(openWithoutPath.stdout), {
      decision: "allow",
      overwrite: { specPath: specRailSpec },
    });

    // 4. PreToolUse on lazy call_mcp_tool targeting railspec_studio -> merges specPath into Arguments
    const lazyReadWithoutPath = runHook({
      hookEventName: "PreToolUse",
      toolCall: {
        name: "call_mcp_tool",
        args: {
          ServerName: "railspec_studio",
          ToolName: "intent_read",
          Arguments: { activate: false },
        },
      },
      workspacePaths: [wsRailSpec],
      cwd: wsRailSpec,
    });
    assert.equal(lazyReadWithoutPath.status, 0);
    assert.deepEqual(JSON.parse(lazyReadWithoutPath.stdout), {
      decision: "allow",
      overwrite: {
        Arguments: { activate: false, specPath: specRailSpec },
      },
    });

    // 5. Explicit specPath is preserved (no overwrite)
    const openWithExplicitPath = runHook({
      hookEventName: "PreToolUse",
      toolCall: {
        name: "mcp_railspec_studio_intent_open_studio",
        args: { specPath: specOther },
      },
      workspacePaths: [wsRailSpec],
      cwd: wsRailSpec,
    });
    assert.equal(openWithExplicitPath.status, 0);
    assert.deepEqual(JSON.parse(openWithExplicitPath.stdout), {
      decision: "allow",
    });

    // 6. Uninitialized workspace: intent_list_specs injects workspaceRoot; intent_write injects <root>/intent.yaml; intent_open_studio does NOT inject non-existent specPath
    const listUninit = runHook({
      hookEventName: "PreToolUse",
      toolCall: {
        name: "call_mcp_tool",
        args: {
          ServerName: "railspec_studio",
          ToolName: "intent_list_specs",
          Arguments: {},
        },
      },
      workspacePaths: [wsUninit],
      cwd: wsUninit,
    });
    assert.equal(listUninit.status, 0);
    assert.deepEqual(JSON.parse(listUninit.stdout), {
      decision: "allow",
      overwrite: { Arguments: { workspaceRoot: wsUninit } },
    });

    const openUninit = runHook({
      hookEventName: "PreToolUse",
      toolCall: {
        name: "mcp_railspec_studio_intent_open_studio",
        args: {},
      },
      workspacePaths: [wsUninit],
      cwd: wsUninit,
    });
    assert.equal(openUninit.status, 0);
    assert.deepEqual(JSON.parse(openUninit.stdout), { decision: "allow" });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
