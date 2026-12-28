import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";

const ROOT = resolve(import.meta.dirname, "..");
const MCP_SERVER_BIN = join(ROOT, "dist-mcp", "guardrail-server.mjs");
const CLI_BIN = join(ROOT, "dist-mcp", "intent-cli.mjs");

const SAMPLE_SPEC = `version: "0.1"
id: multi-ide-check
intent:
  raw: Notify active users when their trial is almost over.
bindings: []
assertions: []
invariants: []
`;

function startMcpClient(cwd, specPath) {
  const child = spawn(
    process.execPath,
    [MCP_SERVER_BIN, "--spec", specPath, "--root", cwd],
    {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
    }
  );
  const rl = createInterface({ input: child.stdout });
  let nextId = 1;
  const pending = new Map();

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const msg = JSON.parse(trimmed);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        entry.resolve(msg);
      }
    } catch {
      // Ignore non-JSON lines
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolveReq, rejectReq) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectReq(new Error(`MCP timeout for ${method}`));
      }, 10_000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolveReq(msg);
        },
      });
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`
      );
    });

  const close = () => {
    rl.close();
    child.kill("SIGTERM");
  };

  return { send, close };
}

test("Cursor 2.6+ & Claude Desktop MCP Apps protocol negotiation, ui:// resource, and app tool visibility", async () => {
  const ws = mkdtempSync(join(tmpdir(), "railspec-cursor-"));
  const specPath = join(ws, "intent.yaml");
  writeFileSync(specPath, SAMPLE_SPEC, "utf8");

  // 1. Simulate Cursor 2.6+ (protocol 2025-11-25 + io.modelcontextprotocol/ui extension)
  const cursorClient = startMcpClient(ws, specPath);
  try {
    const init = await cursorClient.send("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {
        extensions: {
          "io.modelcontextprotocol/ui": {
            mimeTypes: ["text/html;profile=mcp-app"],
          },
        },
      },
      clientInfo: { name: "cursor", version: "2.6.0" },
    });

    assert.equal(init.result.protocolVersion, "2025-11-25");
    assert.deepEqual(
      init.result.capabilities.extensions["io.modelcontextprotocol/ui"]
        .mimeTypes,
      ["text/html;profile=mcp-app"]
    );

    const toolsRes = await cursorClient.send("tools/list");
    const byName = new Map(toolsRes.result.tools.map((t) => [t.name, t]));
    const studioTool = byName.get("intent_open_studio");
    assert.equal(studioTool._meta.ui.resourceUri, "ui://railspec/studio.html");
    assert.deepEqual(studioTool._meta.ui.visibility, ["model", "app"]);
    assert.equal(studioTool.annotations.readOnlyHint, true);
    assert.equal(studioTool.annotations.openWorldHint, false);
    assert.deepEqual(byName.get("intent_read")._meta.ui.visibility, [
      "model",
      "app",
    ]);
    assert.equal(byName.get("intent_read").annotations.readOnlyHint, true);
    assert.equal(byName.get("intent_read").annotations.openWorldHint, false);
    assert.deepEqual(byName.get("intent_write")._meta.ui.visibility, [
      "model",
      "app",
    ]);
    assert.equal(byName.get("intent_write").annotations.readOnlyHint, false);
    assert.equal(byName.get("intent_write").annotations.openWorldHint, false);

    const openRes = await cursorClient.send("tools/call", {
      name: "intent_open_studio",
      arguments: {
        specPath,
        phase: "p1",
        issues: [
          {
            phrase: "active users",
            reason: "Needs concrete activity window.",
            suggestions: [
              {
                label: "Logged in within 14 days",
                type: "query_filter",
                definition: "last_login_at >= NOW() - INTERVAL '14 days'",
                recommended: true,
              },
            ],
          },
        ],
      },
    });
    assert.equal(
      openRes.result._meta.ui.resourceUri,
      "ui://railspec/studio.html"
    );
    assert.equal(openRes.result.structuredContent.issues.length, 1);
    assert.ok(
      !openRes.result.content[0].text.includes("railspec studio"),
      "UI-capable hosts should not receive terminal-only fallback hint"
    );

    const htmlRes = await cursorClient.send("resources/read", {
      uri: "ui://railspec/studio.html",
    });
    assert.equal(
      htmlRes.result.contents[0].mimeType,
      "text/html;profile=mcp-app"
    );
    assert.ok(htmlRes.result.contents[0].text.includes("<!doctype html>") || htmlRes.result.contents[0].text.includes("<!DOCTYPE html>"));
  } finally {
    cursorClient.close();
  }

  // 2. Simulate Claude Desktop (protocol 2025-06-18 + io.modelcontextprotocol/ui)
  const claudeDesktopClient = startMcpClient(ws, specPath);
  try {
    const init = await claudeDesktopClient.send("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {
        extensions: {
          "io.modelcontextprotocol/ui": {
            mimeTypes: ["text/html;profile=mcp-app"],
          },
        },
      },
      clientInfo: { name: "claude-desktop", version: "1.0.0" },
    });
    assert.equal(init.result.protocolVersion, "2025-06-18");
    const resources = await claudeDesktopClient.send("resources/list");
    assert.ok(
      resources.result.resources.some(
        (r) =>
          r.uri === "ui://railspec/studio.html" &&
          r.mimeType === "text/html;profile=mcp-app"
      )
    );
  } finally {
    claudeDesktopClient.close();
    rmSync(ws, { recursive: true, force: true });
  }
});

test("Claude Code CLI & Codex fallback + `railspec studio` live local companion sync and security", async () => {
  const ws = mkdtempSync(join(tmpdir(), "railspec-codex-claude-"));
  const specPath = join(ws, "intent.yaml");
  writeFileSync(specPath, SAMPLE_SPEC, "utf8");

  // 1. Simulate Codex / Claude Code CLI (no io.modelcontextprotocol/ui capability)
  const cliHost = startMcpClient(ws, specPath);
  try {
    const init = await cliHost.send("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "codex", version: "0.1.0" },
    });
    assert.equal(init.result.protocolVersion, "2025-03-26");

    const openRes = await cliHost.send("tools/call", {
      name: "intent_open_studio",
      arguments: {
        specPath,
        phase: "p1",
        issues: [
          {
            phrase: "almost over",
            reason: "Needs concrete day threshold.",
            suggestions: [
              {
                label: "3 days before trial end",
                type: "threshold",
                definition: "trial_ends_at <= NOW() + INTERVAL '3 days'",
                recommended: true,
              },
            ],
          },
        ],
      },
    });
    assert.ok(
      openRes.result.content[0].text.includes("railspec studio"),
      "Non-UI hosts should get the `railspec studio` live companion hint"
    );
  } finally {
    cliHost.close();
  }

  // 2. Boot `railspec studio --no-open --port 0` and verify live sync + token/traversal protection
  const studioProc = spawn(
    process.execPath,
    [CLI_BIN, "studio", "--spec", specPath, "--port", "0", "--no-open"],
    { cwd: ws, stdio: ["ignore", "pipe", "pipe"] }
  );

  try {
    const studioUrl = await new Promise((resolveUrl, rejectUrl) => {
      const timer = setTimeout(
        () => rejectUrl(new Error("Timed out waiting for railspec studio URL")),
        10_000
      );
      const rl = createInterface({ input: studioProc.stdout });
      rl.on("line", (line) => {
        const match = line.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) {
          clearTimeout(timer);
          rl.close();
          resolveUrl(match[0]);
        }
      });
      studioProc.once("exit", (code) => {
        clearTimeout(timer);
        rejectUrl(new Error(`railspec studio exited early with code ${code}`));
      });
    });

    // Fetch Studio HTML and extract per-session token
    const htmlResp = await fetch(studioUrl);
    assert.equal(htmlResp.status, 200);
    const html = await htmlResp.text();
    const tokenMatch = html.match(
      /window\.__RAILSPEC_LOCAL_STUDIO__=\{"token":"([a-f0-9]+)"\}/
    );
    assert.ok(tokenMatch, "Studio HTML should inject local studio bootstrap token");
    const token = tokenMatch[1];

    // Unauthenticated API request must fail with 401
    const unauth = await fetch(`${studioUrl}/api/studio/read`);
    assert.equal(unauth.status, 401);

    // Authenticated read must include intent.yaml AND the MCP-pushed issues from Codex/Claude Code
    const readResp = await fetch(`${studioUrl}/api/studio/read`, {
      headers: { "X-RailSpec-Token": token },
    });
    assert.equal(readResp.status, 200);
    const readData = await readResp.json();
    assert.equal(readData.initialized, true);
    assert.equal(readData.graph.id, "multi-ide-check");
    assert.equal(readData.issues.length, 1);
    assert.equal(readData.issues[0].phrase, "almost over");

    // Authenticated write persists binding back to intent.yaml
    const updatedGraph = {
      ...readData.graph,
      bindings: [
        {
          id: "bind-1",
          phrase: "almost over",
          type: "threshold",
          definition: "trial_ends_at <= NOW() + INTERVAL '3 days'",
          start: 35,
          end: 46,
        },
      ],
    };
    const writeResp = await fetch(`${studioUrl}/api/studio/write`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-RailSpec-Token": token,
      },
      body: JSON.stringify({ graph: updatedGraph, specPath }),
    });
    const writeBodyText = await writeResp.text();
    assert.equal(writeResp.status, 200, writeBodyText);
    const savedDisk = readFileSync(specPath, "utf8");
    assert.ok(savedDisk.includes("bind-1"));

    // Path traversal outside workspace root must be rejected with 400
    const traversal = await fetch(`${studioUrl}/api/studio/write`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-RailSpec-Token": token,
      },
      body: JSON.stringify({
        graph: updatedGraph,
        specPath: join(ws, "..", "escaped.yaml"),
      }),
    });
    assert.equal(traversal.status, 400);
  } finally {
    studioProc.kill("SIGTERM");
    rmSync(ws, { recursive: true, force: true });
  }
});

test("`railspec setup` installs valid absolute-node configs for Cursor, Codex, Claude Code, and Claude Desktop", () => {
  const ws = mkdtempSync(join(tmpdir(), "railspec-setup-multi-"));
  try {
    // Cursor
    const cursorRun = spawnSync(
      process.execPath,
      [CLI_BIN, "setup", "cursor", "--install", ws],
      { encoding: "utf8" }
    );
    assert.equal(cursorRun.status, 0, cursorRun.stderr);
    const cursorMcp = JSON.parse(
      readFileSync(join(ws, ".cursor", "mcp.json"), "utf8")
    );
    assert.equal(cursorMcp.mcpServers.railspec.command, process.execPath);
    assert.equal(cursorMcp.mcpServers.railspec.args[0], MCP_SERVER_BIN);
    const cursorRule = readFileSync(
      join(ws, ".cursor", "rules", "railspec.mdc"),
      "utf8"
    );
    assert.ok(cursorRule.includes("intent_open_studio"));
    const cursorHooks = JSON.parse(
      readFileSync(join(ws, ".cursor", "hooks.json"), "utf8")
    );
    assert.equal(cursorHooks.version, 1);
    assert.equal(cursorHooks.hooks.preToolUse[0].failClosed, true);
    assert.match(
      cursorHooks.hooks.preToolUse[0].command,
      /hook --format cursor/
    );

    // Codex
    const codexRun = spawnSync(
      process.execPath,
      [CLI_BIN, "setup", "codex", "--install", ws],
      { encoding: "utf8" }
    );
    assert.equal(codexRun.status, 0, codexRun.stderr);
    const codexToml = readFileSync(
      join(ws, ".codex", "config.toml"),
      "utf8"
    );
    assert.ok(codexToml.includes("[mcp_servers.railspec]"));
    assert.ok(codexToml.includes(JSON.stringify(process.execPath)));
    assert.ok(codexToml.includes(JSON.stringify(MCP_SERVER_BIN)));
    const codexHooks = JSON.parse(
      readFileSync(join(ws, ".codex", "hooks.json"), "utf8")
    );
    assert.equal(
      codexHooks.hooks.PreToolUse[0].matcher,
      "apply_patch|Edit|Write|Bash"
    );
    assert.match(
      codexHooks.hooks.PreToolUse[0].hooks[0].command,
      /hook --format codex/
    );

    // Claude Code
    const claudeRun = spawnSync(
      process.execPath,
      [CLI_BIN, "setup", "claude", "--install", ws],
      { encoding: "utf8" }
    );
    assert.equal(claudeRun.status, 0, claudeRun.stderr);
    const claudeMcp = JSON.parse(readFileSync(join(ws, ".mcp.json"), "utf8"));
    assert.equal(claudeMcp.mcpServers.railspec.command, process.execPath);

    // Claude Desktop
    const desktopConfig = join(ws, "claude_desktop_config.json");
    const desktopRun = spawnSync(
      process.execPath,
      [CLI_BIN, "setup", "claude-desktop", "--install", desktopConfig],
      { encoding: "utf8" }
    );
    assert.equal(desktopRun.status, 0, desktopRun.stderr);
    const desktopJson = JSON.parse(readFileSync(desktopConfig, "utf8"));
    assert.equal(desktopJson.mcpServers.railspec.command, process.execPath);

    // Published npm mode (`--published`) must emit `npx -y railspec mcp` and `npx -y railspec hook`
    const pubWs = mkdtempSync(join(tmpdir(), "railspec-setup-pub-"));
    try {
      const pubCursor = spawnSync(
        process.execPath,
        [CLI_BIN, "setup", "cursor", "--published", "--install", pubWs],
        { encoding: "utf8" }
      );
      assert.equal(pubCursor.status, 0, pubCursor.stderr);
      const pubCursorMcp = JSON.parse(
        readFileSync(join(pubWs, ".cursor", "mcp.json"), "utf8")
      );
      assert.ok(pubCursorMcp.mcpServers.railspec.command.endsWith("npx") || pubCursorMcp.mcpServers.railspec.command.endsWith("npx.cmd"));
      assert.deepEqual(pubCursorMcp.mcpServers.railspec.args, ["-y", "railspec", "mcp"]);

      // `grok` installs native `.grok/config.toml` (Grok Build TUI) + `.cursor/mcp.json` (IDE)
      const grokWs = mkdtempSync(join(tmpdir(), "railspec-setup-grok-"));
      try {
        const grokRun = spawnSync(
          process.execPath,
          [CLI_BIN, "setup", "grok", "--published", "--install", grokWs],
          { encoding: "utf8" }
        );
        assert.equal(grokRun.status, 0, grokRun.stderr);
        const grokToml = readFileSync(
          join(grokWs, ".grok", "config.toml"),
          "utf8"
        );
        assert.ok(grokToml.includes("[mcp_servers.railspec]"));
        assert.ok(grokToml.includes('"-y", "railspec", "mcp"'));
        const grokMcp = JSON.parse(
          readFileSync(join(grokWs, ".cursor", "mcp.json"), "utf8")
        );
        assert.deepEqual(grokMcp.mcpServers.railspec.args, ["-y", "railspec", "mcp"]);
      } finally {
        rmSync(grokWs, { recursive: true, force: true });
      }

      const pubCodex = spawnSync(
        process.execPath,
        [CLI_BIN, "setup", "codex", "--published", "--install", pubWs],
        { encoding: "utf8" }
      );
      assert.equal(pubCodex.status, 0, pubCodex.stderr);
      const pubCodexToml = readFileSync(
        join(pubWs, ".codex", "config.toml"),
        "utf8"
      );
      assert.ok(pubCodexToml.includes('"-y", "railspec", "mcp"'));

      const pubDesktopConfig = join(pubWs, "claude_desktop_config.json");
      const pubDesktop = spawnSync(
        process.execPath,
        [CLI_BIN, "setup", "claude-desktop", "--published", "--install", pubDesktopConfig],
        { encoding: "utf8" }
      );
      assert.equal(pubDesktop.status, 0, pubDesktop.stderr);
      const pubDesktopJson = JSON.parse(readFileSync(pubDesktopConfig, "utf8"));
      assert.deepEqual(pubDesktopJson.mcpServers.railspec.args, ["-y", "railspec", "mcp"]);

      const pubClaude = spawnSync(
        process.execPath,
        [CLI_BIN, "setup", "claude", "--published", "--install", pubWs],
        { encoding: "utf8" }
      );
      assert.equal(pubClaude.status, 0, pubClaude.stderr);
      const pubClaudeMcp = JSON.parse(
        readFileSync(join(pubWs, ".mcp.json"), "utf8")
      );
      assert.deepEqual(pubClaudeMcp.mcpServers.railspec.args, ["-y", "railspec", "mcp"]);
      const pubClaudeSettings = JSON.parse(
        readFileSync(join(pubWs, ".claude", "settings.json"), "utf8")
      );
      assert.ok(
        pubClaudeSettings.hooks.PreToolUse[0].hooks[0].command.includes(
          "-y railspec hook --format claude"
        )
      );

      // Static marketplace & integration templates must use published `npx -y railspec mcp`
      const rootMcp = JSON.parse(readFileSync(join(ROOT, ".mcp.json"), "utf8"));
      assert.equal(rootMcp.mcpServers.railspec.command, "npx");
      assert.deepEqual(rootMcp.mcpServers.railspec.args, ["-y", "railspec", "mcp"]);

      const claudePluginMcp = JSON.parse(
        readFileSync(join(ROOT, "integrations", "claude-code", ".mcp.json"), "utf8")
      );
      assert.equal(claudePluginMcp.mcpServers.railspec.command, "npx");
      assert.deepEqual(claudePluginMcp.mcpServers.railspec.args, ["-y", "railspec", "mcp"]);

      const cursorTpl = JSON.parse(
        readFileSync(join(ROOT, "integrations", "cursor", "mcp.json"), "utf8")
      );
      assert.equal(cursorTpl.mcpServers.railspec.command, "npx");
      assert.deepEqual(cursorTpl.mcpServers.railspec.args, ["-y", "railspec", "mcp"]);

      const codexTpl = readFileSync(
        join(ROOT, "integrations", "codex", "config.toml"),
        "utf8"
      );
      assert.ok(codexTpl.includes('command = "npx"'));
      assert.ok(codexTpl.includes('args = ["-y", "railspec", "mcp"]'));

      // Marketplace manifests
      const claudeMarketplace = JSON.parse(
        readFileSync(join(ROOT, ".claude-plugin", "marketplace.json"), "utf8")
      );
      assert.equal(claudeMarketplace.plugins[0].name, "railspec");
      assert.equal(claudeMarketplace.owner.name, "LoopGain Technologies Inc.");

      const cursorPlugin = JSON.parse(
        readFileSync(join(ROOT, ".cursor-plugin", "plugin.json"), "utf8")
      );
      assert.equal(cursorPlugin.name, "railspec");
      assert.equal(cursorPlugin.author.name, "LoopGain Technologies Inc.");
    } finally {
      rmSync(pubWs, { recursive: true, force: true });
    }
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("Claude Desktop cwd='/' guidance and shell !invokes bypass hardening (git -f, --force-with-lease, sh -c)", async () => {
  const ws = mkdtempSync(join(tmpdir(), "railspec-shell-hardening-"));
  const specPath = join(ws, "intent.yaml");
  writeFileSync(
    specPath,
    `version: "0.1"
id: shell-hardening
intent:
  raw: Block force pushes and hook bypasses.
bindings: []
assertions: []
invariants:
  - id: inv-force-push
    rule: "command !invokes 'git push --force'"
    on_violation: block_call
    tools: ["shell"]
  - id: inv-no-verify
    rule: "command !invokes 'git commit --no-verify'"
    on_violation: block_call
    tools: ["shell"]
`,
    "utf8"
  );

  // 1. Test shell !invokes bypasses through guardrail_evaluate_tool_call
  const client = startMcpClient(ws, specPath);
  try {
    await client.send("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "claude-desktop", version: "1.0.0" },
    });

    const mustBlock = [
      "git push --force origin main",
      "git push -f origin main",
      "git push --force-with-lease origin main",
      "git push --force-if-includes origin main",
      "git -C . push origin +main",
      "git push origin +HEAD:main",
      'sh -c "git push --force origin main"',
      'bash -lc "git push -f"',
      "git commit -n -m 'skip'",
      'zsh -c "git commit --no-verify -m skip"',
    ];
    for (const command of mustBlock) {
      const res = await client.send("tools/call", {
        name: "guardrail_evaluate_tool_call",
        arguments: { specPath, tool: "run_command", payload: { command } },
      });
      assert.equal(res.result.isError, false);
      assert.equal(
        res.result.structuredContent.allowed,
        false,
        `Expected command to be blocked: ${command}`
      );
    }

    const mustAllow = [
      "git push origin main",
      "git commit -m 'normal commit'",
      "grep 'git push --force' README.md",
      'echo "git push -f"',
    ];
    for (const command of mustAllow) {
      const res = await client.send("tools/call", {
        name: "guardrail_evaluate_tool_call",
        arguments: { specPath, tool: "run_command", payload: { command } },
      });
      assert.equal(
        res.result.structuredContent.allowed,
        true,
        `Expected command to be allowed: ${command}`
      );
    }
  } finally {
    client.close();
    rmSync(ws, { recursive: true, force: true });
  }

  // 2. Test Claude Desktop launching MCP server with cwd="/"
  const rootChild = spawn(process.execPath, [MCP_SERVER_BIN], {
    cwd: "/",
    stdio: ["pipe", "pipe", "pipe"],
  });
  const rl = createInterface({ input: rootChild.stdout });
  let nextId = 1;
  const pending = new Map();
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const msg = JSON.parse(trimmed);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        entry.resolve(msg);
      }
    } catch {
      // ignore
    }
  });
  const sendRoot = (method, params = {}) =>
    new Promise((resolveReq, rejectReq) => {
      const id = nextId++;
      const timer = setTimeout(
        () => rejectReq(new Error(`Timeout for ${method}`)),
        10_000
      );
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolveReq(msg);
        },
      });
      rootChild.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`
      );
    });

  try {
    await sendRoot("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "claude-desktop", version: "1.0.0" },
    });
    const readRes = await sendRoot("tools/call", {
      name: "intent_read",
      arguments: {},
    });
    const text = readRes.result.content[0].text;
    assert.ok(text.includes('cwd is "/"'), `Unexpected root message: ${text}`);
    assert.ok(text.includes("specPath"), `Expected specPath guidance: ${text}`);
  } finally {
    rl.close();
    rootChild.kill("SIGTERM");
  }
});

test("multi-violation severity escalation, missing code/schema ref drift errors, and compiled test TODO header", async () => {
  const ws = mkdtempSync(join(tmpdir(), "railspec-severity-drift-"));
  const specPath = join(ws, "intent.yaml");
  const codePath = join(ws, "winback.ts");
  writeFileSync(codePath, "export function isDormant(days: number) { return days >= 90; }\n", "utf8");
  writeFileSync(
    specPath,
    `version: "0.1"
id: winback-campaign
intent:
  raw: Email inactive paying customers who are not unsubscribed.
  schema_context: |
    CREATE TABLE users (id UUID, opted_out BOOLEAN);
bindings:
  - id: bind-1
    phrase: inactive
    start: 6
    end: 14
    type: query_filter
    schema_ref: winback.ts#isInactive
    definition: "days_since_login >= 90"
  - id: bind-2
    phrase: unsubscribed
    start: 45
    end: 57
    type: query_filter
    schema_ref: users.unsubscribed
    definition: "users.unsubscribed == false"
assertions:
  - id: edge-01
    scenario: Skip unsubscribed customer
    input: { unsubscribed: true }
    expected: { send: false }
invariants:
  - id: inv-batch
    rule: "batch_size <= 500"
    on_violation: block_call
  - id: inv-casl
    rule: "includes_unsubscribed == false"
    on_violation: halt_and_alert
`,
    "utf8"
  );

  const client = startMcpClient(ws, specPath);
  try {
    await client.send("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "claude-desktop", version: "1.0.0" },
    });

    // 1. Breaking both inv-batch (block_call) and inv-casl (halt_and_alert) must escalate to halt_and_alert & list both
    const evalRes = await client.send("tools/call", {
      name: "guardrail_evaluate_tool_call",
      arguments: {
        specPath,
        tool: "email.send_campaign",
        payload: { batch_size: 900, includes_unsubscribed: true },
      },
    });
    assert.equal(evalRes.result.isError, false);
    const decision = evalRes.result.structuredContent;
    assert.equal(decision.allowed, false);
    assert.equal(decision.action, "halt_and_alert");
    assert.equal(decision.violatedInvariant.id, "inv-casl");
    assert.equal(decision.violations.length, 2);
    assert.ok(decision.reason.includes("inv-batch"));

    // 2. Missing code symbol (isInactive) and missing schema column (unsubscribed) must be drift ERRORS
    const driftRes = await client.send("tools/call", {
      name: "intent_check_drift",
      arguments: { specPath },
    });
    const report = driftRes.result.structuredContent;
    assert.ok(report.errorCount >= 2, `Expected >= 2 errors, got ${report.errorCount}`);
    assert.equal(
      report.findings.find((f) => f.id === "binding-symbol-bind-1")?.severity,
      "error"
    );
    assert.equal(
      report.findings.find((f) => f.id === "binding-schema-bind-2")?.severity,
      "error"
    );

    // 3. Compiled Vitest & pytest include clear TODO header when entrypoint is omitted
    const vitestRes = await client.send("tools/call", {
      name: "intent_compile",
      arguments: { specPath, format: "vitest" },
    });
    assert.ok(vitestRes.result.content[0].text.includes("TODO: Export `executeIntent`"));

    const pytestRes = await client.send("tools/call", {
      name: "intent_compile",
      arguments: { specPath, format: "pytest" },
    });
    assert.ok(pytestRes.result.content[0].text.includes("TODO: Define `execute_intent`"));
  } finally {
    client.close();
    rmSync(ws, { recursive: true, force: true });
  }
});
