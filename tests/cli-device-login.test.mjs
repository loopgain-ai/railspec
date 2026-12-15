import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const credsMod = await bundleTsModule("cli/credentials.ts");

test("CLI device login enforces HTTPS, polls pending -> approved, saves 0600 credentials, and integrates with status/logout", async () => {
  const dir = mkdtempSync(join(tmpdir(), "railspec-login-test-"));
  const credsPath = join(dir, "credentials.json");

  try {
    // 1. Plaintext http:// must be rejected
    await assert.rejects(
      () =>
        credsMod.runDeviceLogin({
          endpoint: "http://evil.example.com",
          noBrowser: true,
          credentialsPath: credsPath,
        }),
      /HTTPS is required/i
    );

    // 2. Full device flow with 1 pending poll then approved
    let pollCalls = 0;
    const prompted = [];
    const mockFetch = async (url) => {
      if (String(url).endsWith("/v1/auth/device/code")) {
        return new Response(
          JSON.stringify({
            device_code: "dev_abc123",
            user_code: "ABCD-EFGH",
            verification_uri: "https://railspec.dev/device",
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            interval: 1,
          }),
          { status: 201 }
        );
      }
      if (String(url).endsWith("/v1/auth/device/token")) {
        pollCalls++;
        if (pollCalls === 1) {
          return new Response(JSON.stringify({ error: "authorization_pending" }), { status: 400 });
        }
        return new Response(
          JSON.stringify({
            access_token: "rsk_cli_live_demo_token",
            org_slug: "acme",
            ed25519_public_key: "-----BEGIN PUBLIC KEY-----\nDEMO\n-----END PUBLIC KEY-----",
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    };

    const result = await credsMod.runDeviceLogin({
      endpoint: "https://api.railspec.dev",
      noBrowser: true,
      credentialsPath: credsPath,
      pollIntervalMs: 10,
      fetchImpl: mockFetch,
      onPrompt: (info) => prompted.push(info),
    });

    assert.equal(prompted.length, 1);
    assert.equal(prompted[0].userCode, "ABCD-EFGH");
    assert.equal(pollCalls, 2);
    assert.equal(result.credentials.orgSlug, "acme");
    assert.equal(result.credentials.accessToken, "rsk_cli_live_demo_token");

    if (process.platform !== "win32") {
      const mode = statSync(credsPath).mode & 0o777;
      assert.equal(mode, 0o600);
    }

    const loaded = credsMod.readStoredCredentials(credsPath);
    assert.equal(loaded?.orgSlug, "acme");

    // 3. `railspec status --json` detects stored credentials
    const statusRun = spawnSync(
      process.execPath,
      ["dist-mcp/intent-cli.mjs", "status", "--json"],
      {
        encoding: "utf8",
        env: { ...process.env, RAILSPEC_TOKEN: "", RAILSPEC_CREDENTIALS_PATH: credsPath },
      }
    );
    assert.equal(statusRun.status, 0, statusRun.stderr);
    const statusJson = JSON.parse(statusRun.stdout);
    assert.equal(statusJson.plan, "teams_connected");
    assert.equal(statusJson.orgSlug, "acme");

    // 4. `railspec logout` removes stored credentials
    const logoutRun = spawnSync(
      process.execPath,
      ["dist-mcp/intent-cli.mjs", "logout"],
      {
        encoding: "utf8",
        env: { ...process.env, RAILSPEC_CREDENTIALS_PATH: credsPath },
      }
    );
    assert.equal(logoutRun.status, 0, logoutRun.stderr);
    assert.equal(credsMod.readStoredCredentials(credsPath), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
