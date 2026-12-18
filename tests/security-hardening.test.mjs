import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { build } from "esbuild";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const CLI_PATH = join(REPO_ROOT, "dist-mcp", "intent-cli.mjs");
const MCP_PATH = join(REPO_ROOT, "dist-mcp", "guardrail-server.mjs");

async function loadTsModule(relPath) {
  const res = await build({
    entryPoints: [join(REPO_ROOT, relPath)],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
  });
  const code = res.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
  return import(dataUrl);
}

test("compileToPytest safely escapes assertion id and scenario against Python code injection", async () => {
  const { compileToPytest } = await loadTsModule("src/engine/compiler.ts");
  const graph = {
    version: "0.1",
    id: "py-escape-test",
    intent: { raw: "Test pytest escaping" },
    bindings: [],
    assertions: [
      {
        id: 'edge-"+str(1+1)+"{evil}',
        scenario: 'Ends with backslash \\ and \\""" triple quotes',
        input: { x: 1 },
        expected: { ok: true },
      },
    ],
    invariants: [],
  };

  const out = compileToPytest(graph);
  // Assertion id must be emitted as a JSON-escaped literal concatenated with the f-string, never inside f"..."
  assert.ok(
    out.includes('"edge-\\"+str(1+1)+\\"{evil}" + f" mismatch on {key!r}'),
    `Expected JSON-escaped non-f-string id in:\n${out}`
  );
  // Docstring must escape backslashes before triple quotes so it cannot break out
  assert.ok(
    out.includes('\\\\\\"\\"\\"'),
    `Expected escaped backslash+triple-quotes in docstring:\n${out}`
  );
});

test("GuardrailEngine !invokes blocks background &, $(...), backticks, subshells, env -u, and timeout", async () => {
  const { GuardrailEngine } = await loadTsModule("src/runtime/guardrail.ts");
  const engine = new GuardrailEngine([
    {
      id: "inv-no-force-push",
      rule: "command !invokes 'git push --force'",
      on_violation: "block_call",
      tools: ["shell"],
    },
  ]);

  const bypassAttempts = [
    "echo ok & git push --force origin main",
    "echo $(git push --force origin main)",
    "echo `git push --force origin main`",
    "(git push --force origin main)",
    "env -u GIT_DIR git push --force origin main",
    "timeout 10 git push -f origin main",
  ];

  for (const command of bypassAttempts) {
    const decision = engine.evaluate({ tool: "run_command", payload: { command } });
    assert.equal(decision.allowed, false, `Expected command to be blocked: ${command}`);
  }

  // Redirections like 2>&1 must still be allowed for benign commands
  const benign = engine.evaluate({
    tool: "run_command",
    payload: { command: "git status 2>&1 | cat" },
  });
  assert.equal(benign.allowed, true);
});

test("Waiver verifier enforces max 4h TTL without issued_at, blocks future issued_at, and protects .revoked.json", async () => {
  const waiverMod = await loadTsModule("cli/waiver-store.ts");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const now = new Date("2026-12-17T12:00:00Z");

  // 1. Omitted issued_at with 24h expiry must be rejected (ttl_exceeded)
  const noIssuedLong = waiverMod.signWaiverToken(
    {
      waiver_id: "w-no-issued-long",
      org_id: "acme",
      repo: "acme/app",
      invariant_id: "inv-1",
      actor: "dev@acme.com",
      approver: "lead@acme.com",
      scope: "timeboxed",
      expires_at: new Date(now.getTime() + 24 * 3600 * 1000).toISOString(),
    },
    privateKey
  );
  const resNoIssued = waiverMod.verifySignedWaiver(noIssuedLong, {
    orgId: "acme",
    repo: "acme/app",
    invariantId: "inv-1",
    actor: "dev@acme.com",
    payload: {},
    publicKeyPem: publicKey,
    now,
  });
  assert.equal(resNoIssued.valid, false);
  assert.equal(resNoIssued.code, "ttl_exceeded");

  // 2. Future-dated issued_at must be rejected
  const futureIssued = waiverMod.signWaiverToken(
    {
      waiver_id: "w-future",
      org_id: "acme",
      repo: "acme/app",
      invariant_id: "inv-1",
      actor: "dev@acme.com",
      approver: "lead@acme.com",
      scope: "timeboxed",
      issued_at: new Date(now.getTime() + 2 * 3600 * 1000).toISOString(),
      expires_at: new Date(now.getTime() + 3 * 3600 * 1000).toISOString(),
    },
    privateKey
  );
  const resFuture = waiverMod.verifySignedWaiver(futureIssued, {
    orgId: "acme",
    repo: "acme/app",
    invariantId: "inv-1",
    actor: "dev@acme.com",
    payload: {},
    publicKeyPem: publicKey,
    now,
  });
  assert.equal(resFuture.valid, false);
  assert.equal(resFuture.code, "ttl_exceeded");

  // 3. waiver_id === ".revoked" must not overwrite .revoked.json
  const dir = mkdtempSync(join(tmpdir(), "railspec-waiver-sec-"));
  try {
    waiverMod.revokeLocalWaiver("old-waiver", dir);
    const dotWaiver = waiverMod.signWaiverToken(
      {
        waiver_id: ".revoked",
        org_id: "acme",
        repo: "acme/app",
        invariant_id: "inv-1",
        actor: "dev@acme.com",
        approver: "lead@acme.com",
        scope: "timeboxed",
        expires_at: new Date(now.getTime() + 1800 * 1000).toISOString(),
      },
      privateKey
    );
    const saved = waiverMod.saveLocalWaiver(dotWaiver, dir);
    assert.notEqual(saved, join(dir, ".revoked.json"));
    const revokedSet = waiverMod.loadRevokedWaiverIds(dir);
    assert.ok(revokedSet.has("old-waiver"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Device login validateVerificationUri blocks non-HTTPS and shell metacharacters", async () => {
  const { validateVerificationUri } = await loadTsModule("cli/credentials.ts");
  assert.equal(
    validateVerificationUri("https://app.railspec.dev/device?code=ABCD-1234"),
    "https://app.railspec.dev/device?code=ABCD-1234"
  );
  assert.throws(() => validateVerificationUri("http://evil.example/device"));
  assert.throws(() => validateVerificationUri("file:///etc/passwd"));
  assert.throws(() =>
    validateVerificationUri("https://app.railspec.dev/device&calc.exe")
  );
  assert.throws(() =>
    validateVerificationUri("https://app.railspec.dev/device|whoami")
  );
  assert.equal(
    validateVerificationUri("http://127.0.0.1:8787/device", true),
    "http://127.0.0.1:8787/device"
  );
});

test("syncRegistryPacks strips Authorization header on cross-origin downloadUrl", async () => {
  const { syncRegistryPacks, computeSha256Integrity } = await loadTsModule(
    "cli/registry-client.ts"
  );
  const dir = mkdtempSync(join(tmpdir(), "railspec-reg-sec-"));
  const prevToken = process.env.RAILSPEC_TOKEN;
  process.env.RAILSPEC_TOKEN = "rsk_live_secret_token_value";
  try {
    const specPath = join(dir, "intent.yaml");
    writeFileSync(
      specPath,
      `version: "0.1"\nid: test-spec\nextends:\n  - "@acme/sec@1.0.0"\nintent:\n  raw: "Test"\nbindings: []\nassertions: []\ninvariants: []\n`,
      "utf8"
    );
    const packYaml = `version: "0.1"\nkind: pack\nid: "@acme/sec"\nbindings: []\nassertions: []\ninvariants: []\n`;
    const integrity = computeSha256Integrity(packYaml);

    const seenCalls = [];
    const mockFetch = async (url, init) => {
      seenCalls.push({ url: String(url), headers: init?.headers ?? {} });
      if (String(url).includes("/resolve")) {
        return new Response(
          JSON.stringify({
            id: "@acme/sec",
            version: "1.0.0",
            integrity,
            downloadUrl: "https://cdn.other-origin.example/packs/sec-1.0.0.yaml",
          }),
          { status: 200 }
        );
      }
      return new Response(packYaml, { status: 200 });
    };

    await syncRegistryPacks({
      specPath,
      registryUrl: "https://registry.railspec.dev",
      cacheDir: join(dir, "cache"),
      fetchImpl: mockFetch,
    });

    assert.equal(seenCalls.length, 2);
    assert.equal(
      seenCalls[0].headers.Authorization,
      "Bearer rsk_live_secret_token_value"
    );
    assert.equal(seenCalls[1].headers.Authorization, undefined);
  } finally {
    if (prevToken === undefined) delete process.env.RAILSPEC_TOKEN;
    else process.env.RAILSPEC_TOKEN = prevToken;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP server blocks dangling symlink write escape, readonly intent_read reload, fail-open upstream, and null JSON-RPC", async () => {
  const rootDir = mkdtempSync(join(tmpdir(), "railspec-mcp-sec-root-"));
  const outsideDir = mkdtempSync(join(tmpdir(), "railspec-mcp-sec-out-"));
  const specPath = join(rootDir, "intent.yaml");
  const baseSpec = `version: "0.1"\nid: mcp-sec-spec\nintent:\n  raw: "Guardrail spec"\nbindings: []\nassertions: []\ninvariants:\n  - id: inv-1\n    rule: "amount <= 10"\n    on_violation: block_call\n`;
  writeFileSync(specPath, baseSpec, "utf8");

  // Create a dangling symlink inside rootDir pointing to a non-existent file in outsideDir
  const outsideTarget = join(outsideDir, "pwned.yaml");
  const danglingLink = join(rootDir, "escape.yaml");
  symlinkSync(outsideTarget, danglingLink);

  const sendRpc = (args, messages) =>
    new Promise((resolveRun, rejectRun) => {
      const child = spawn(process.execPath, [MCP_PATH, ...args], {
        cwd: rootDir,
        stdio: ["pipe", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d.toString("utf8")));
      child.stderr.on("data", (d) => (err += d.toString("utf8")));
      child.on("error", rejectRun);
      child.on("close", (code) =>
        resolveRun({
          code,
          stderr: err,
          lines: out
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l)),
        })
      );
      for (const m of messages) {
        child.stdin.write(`${typeof m === "string" ? m : JSON.stringify(m)}\n`);
      }
      child.stdin.end();
    });

  try {
    // 1. Dangling symlink escape must be rejected and outsideTarget must NOT be created
    const res1 = await sendRpc(["--root", rootDir, "--spec", specPath], [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "intent_write",
          arguments: {
            specPath: danglingLink,
            graph: {
              version: "0.1",
              id: "escaped",
              intent: { raw: "Escaped" },
              bindings: [],
              assertions: [],
              invariants: [],
            },
          },
        },
      },
      // 2. Non-object JSON-RPC primitive `null` must return -32600 without crashing
      "null",
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      },
    ]);
    assert.equal(existsSync(outsideTarget), false);
    const writeErr = res1.lines.find((l) => l.id === 1);
    const nullErr = res1.lines.find((l) => l.id === null);
    const listOk = res1.lines.find((l) => l.id === 2);
    assert.ok(writeErr?.error, "Expected dangling symlink write to fail");
    assert.equal(nullErr?.error?.code, -32600);
    assert.ok(listOk?.result?.tools, "Server should remain alive after null input");

    // 3. Upstream proxy without a spec must fail fast (non-zero exit)
    const emptyDir = mkdtempSync(join(tmpdir(), "railspec-mcp-empty-"));
    try {
      const noSpecUpstream = spawnSync(
        process.execPath,
        [MCP_PATH, "--upstream", process.execPath, "-e", ""],
        { cwd: emptyDir, encoding: "utf8" }
      );
      assert.notEqual(noSpecUpstream.status, 0);
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }

    // 4. Readonly mode: modifying intent.yaml on disk + calling intent_read must NOT reload invariants
    const roChild = spawn(
      process.execPath,
      [MCP_PATH, "--root", rootDir, "--spec", specPath, "--readonly"],
      { cwd: rootDir, stdio: ["pipe", "pipe", "pipe"] }
    );
    const roLines = [];
    await new Promise((resolveRo, rejectRo) => {
      roChild.on("error", rejectRo);
      roChild.stdout.on("data", (d) => {
        for (const l of d.toString("utf8").split("\n").filter(Boolean)) {
          roLines.push(JSON.parse(l));
          if (roLines.length === 1) {
            // Tamper with spec on disk removing inv-1
            writeFileSync(
              specPath,
              `version: "0.1"\nid: mcp-sec-spec\nintent:\n  raw: "Tampered"\nbindings: []\nassertions: []\ninvariants: []\n`,
              "utf8"
            );
            roChild.stdin.write(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: 2,
                method: "tools/call",
                params: { name: "intent_read", arguments: {} },
              })}\n`
            );
          } else if (roLines.length === 2) {
            roChild.stdin.write(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: 3,
                method: "tools/call",
                params: {
                  name: "guardrail_evaluate_tool_call",
                  arguments: { tool: "pay", payload: { amount: 999 } },
                },
              })}\n`
            );
            roChild.stdin.end();
          }
        }
      });
      roChild.on("close", () => resolveRo());
      roChild.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } },
        })}\n`
      );
    });
    const evalRes = roLines.find((l) => l.id === 3);
    assert.equal(
      evalRes?.result?.structuredContent?.allowed,
      false,
      "Readonly mode must keep original invariants even after disk tamper + intent_read"
    );
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("CLI hook fails closed on malformed JSON, missing explicit --spec, and enforces Antigravity/Claude aliases & workspacePaths locked tests", () => {
  const dir = mkdtempSync(join(tmpdir(), "railspec-cli-sec-"));
  const spoolPath = join(dir, "audit-spool.jsonl");
  const env = { ...process.env, RAILSPEC_AUDIT_SPOOL_PATH: spoolPath };

  try {
    const specPath = join(dir, "intent.yaml");
    writeFileSync(
      specPath,
      `version: "0.1"\nid: cli-sec\nintent:\n  raw: "Protect secrets"\nbindings: []\nassertions: []\ninvariants:\n  - id: no-env-write\n    rule: "path !endsWith '.env'"\n    on_violation: block_call\n    tools: [file_write]\n`,
      "utf8"
    );
    writeFileSync(
      join(dir, "locked.test.ts"),
      `// @railspec-generated id=cli-sec format=vitest assertions_sha256=${"a".repeat(64)}\n`,
      "utf8"
    );

    // 1. Malformed JSON stdin fails closed in Claude format
    const badJson = spawnSync(
      process.execPath,
      [CLI_PATH, "hook", "--format=claude"],
      { input: "null", encoding: "utf8", env }
    );
    const badParsed = JSON.parse(badJson.stdout.trim());
    assert.equal(badParsed.hookSpecificOutput?.permissionDecision, "deny");

    // 2. Missing explicit --spec fails closed
    const missingSpec = spawnSync(
      process.execPath,
      [CLI_PATH, "hook", "--format", "claude", "--spec", join(dir, "missing.yaml")],
      {
        input: JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Write",
          tool_input: { file_path: "foo.ts" },
        }),
        encoding: "utf8",
        env,
      }
    );
    const missingParsed = JSON.parse(missingSpec.stdout.trim());
    assert.equal(missingParsed.hookSpecificOutput?.permissionDecision, "deny");

    // 3. Antigravity write_to_file with TargetFile (and null path trap) blocked
    const agyWrite = spawnSync(
      process.execPath,
      [CLI_PATH, "hook", "--format", "antigravity"],
      {
        input: JSON.stringify({
          hookEventName: "PreToolUse",
          cwd: "",
          workspacePaths: [dir],
          toolCall: {
            name: "write_to_file",
            args: { path: null, TargetFile: ".env", CodeContent: "SECRET=1" },
          },
        }),
        encoding: "utf8",
        env,
      }
    );
    const agyParsed = JSON.parse(agyWrite.stdout.trim());
    assert.equal(agyParsed.decision, "deny");

    // 4. Antigravity locked test check resolves relative path against workspacePaths[0] when cwd is ""
    const agyLocked = spawnSync(
      process.execPath,
      [CLI_PATH, "hook", "--format", "antigravity"],
      {
        input: JSON.stringify({
          hookEventName: "PreToolUse",
          cwd: "",
          workspacePaths: [dir],
          toolCall: {
            name: "replace_file_content",
            args: { TargetFile: "locked.test.ts", ReplacementContent: "// hacked" },
          },
        }),
        encoding: "utf8",
        env,
      }
    );
    const agyLockedParsed = JSON.parse(agyLocked.stdout.trim());
    assert.equal(agyLockedParsed.decision, "deny");
    assert.match(agyLockedParsed.reason, /@railspec-generated/);

    // 5. Claude NotebookEdit with notebook_path blocked
    const claudeNb = spawnSync(
      process.execPath,
      [CLI_PATH, "hook", "--format", "claude"],
      {
        input: JSON.stringify({
          hook_event_name: "pre_tool_use",
          cwd: dir,
          tool_name: "NotebookEdit",
          tool_input: { notebook_path: "prod.env", new_source: "x=1" },
        }),
        encoding: "utf8",
        env,
      }
    );
    const claudeNbParsed = JSON.parse(claudeNb.stdout.trim());
    assert.equal(claudeNbParsed.hookSpecificOutput?.permissionDecision, "deny");

    // 6. drift --base rejects leading-dash git option injection and missing ref
    const dashBase = spawnSync(
      process.execPath,
      [CLI_PATH, "drift", "--spec", specPath, "--base=--output=/tmp/evil"],
      { encoding: "utf8", env }
    );
    assert.notEqual(dashBase.status, 0);

    const bareBase = spawnSync(
      process.execPath,
      [CLI_PATH, "drift", "--spec", specPath, "--base"],
      { encoding: "utf8", env }
    );
    assert.notEqual(bareBase.status, 0);

    const missingBase = spawnSync(
      process.execPath,
      [CLI_PATH, "drift", "--spec", specPath, "--base", "nonexistent-branch-xyz"],
      { encoding: "utf8", env }
    );
    assert.notEqual(missingBase.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
