import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { validateRegistryUrl } from "./registry-client";

export const DEFAULT_CLOUD_API_URL = "https://api.railspec.dev";

export interface StoredCredentials {
  endpoint: string;
  orgSlug: string;
  accessToken: string;
  ed25519PublicKey?: string;
  loggedInAt: string;
}

export function defaultCredentialsPath(): string {
  return process.env.RAILSPEC_CREDENTIALS_PATH?.trim()
    ? resolve(process.env.RAILSPEC_CREDENTIALS_PATH.trim())
    : join(homedir(), ".railspec", "credentials.json");
}

export function readStoredCredentials(
  credsPath = defaultCredentialsPath()
): StoredCredentials | null {
  if (!existsSync(credsPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(credsPath, "utf8")) as Partial<StoredCredentials>;
    if (
      typeof parsed.accessToken === "string" &&
      parsed.accessToken.trim().length > 0 &&
      typeof parsed.orgSlug === "string"
    ) {
      return {
        endpoint: typeof parsed.endpoint === "string" ? parsed.endpoint : DEFAULT_CLOUD_API_URL,
        orgSlug: parsed.orgSlug,
        accessToken: parsed.accessToken,
        ...(typeof parsed.ed25519PublicKey === "string" && parsed.ed25519PublicKey
          ? { ed25519PublicKey: parsed.ed25519PublicKey }
          : {}),
        loggedInAt: typeof parsed.loggedInAt === "string" ? parsed.loggedInAt : "",
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeStoredCredentials(
  creds: StoredCredentials,
  credsPath = defaultCredentialsPath()
): string {
  const dir = dirname(credsPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(credsPath, `${JSON.stringify(creds, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    chmodSync(credsPath, 0o600);
  } catch {
    // Windows does not enforce POSIX chmod modes
  }
  return credsPath;
}

export function clearStoredCredentials(credsPath = defaultCredentialsPath()): boolean {
  if (!existsSync(credsPath)) return false;
  unlinkSync(credsPath);
  return true;
}

export function resolveAuthToken(credsPath = defaultCredentialsPath()): string | undefined {
  const envToken = process.env.RAILSPEC_TOKEN?.trim();
  if (envToken) return envToken;
  return readStoredCredentials(credsPath)?.accessToken;
}

const UNSAFE_BROWSER_URI_CHARS = /[\s\0\r\n&|^<>%"'`]/;

export function validateVerificationUri(
  rawUri: string,
  allowLocalhostHttp = false
): string {
  const trimmed = rawUri.trim();
  if (!trimmed || UNSAFE_BROWSER_URI_CHARS.test(trimmed)) {
    throw new Error("Invalid verification_uri returned by device login server.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid verification_uri URL returned by device login server.");
  }
  const isHttps = parsed.protocol === "https:";
  const isAllowedLocalHttp =
    allowLocalhostHttp &&
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]");
  if (!isHttps && !isAllowedLocalHttp) {
    throw new Error(
      `Refusing to open non-HTTPS verification_uri "${parsed.protocol}".`
    );
  }
  return parsed.toString();
}

function tryOpenBrowser(url: string, allowLocalhostHttp = false): boolean {
  try {
    const safeUrl = validateVerificationUri(url, allowLocalhostHttp);
    const cmd =
      process.platform === "darwin"
        ? "open"
        : process.platform === "win32"
          ? "cmd"
          : "xdg-open";
    const args =
      process.platform === "win32" ? ["/c", "start", "", safeUrl] : [safeUrl];
    const res = spawnSync(cmd, args, { stdio: "ignore" });
    return res.status === 0;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

export interface DeviceLoginOptions {
  endpoint?: string;
  noBrowser?: boolean;
  credentialsPath?: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
  allowLocalhostHttp?: boolean;
  fetchImpl?: typeof fetch;
  onPrompt?: (info: { userCode: string; verificationUri: string; browserOpened: boolean }) => void;
}

/**
 * Runs OAuth 2.0 Device Authorization Flow (`POST /v1/auth/device/code` -> poll `/v1/auth/device/token`)
 * and stores credentials in `~/.railspec/credentials.json` with mode 0600.
 */
export async function runDeviceLogin(
  options: DeviceLoginOptions = {}
): Promise<{ credentials: StoredCredentials; credentialsPath: string }> {
  const rawEndpoint =
    options.endpoint?.trim() ||
    process.env.RAILSPEC_CLOUD_URL?.trim() ||
    DEFAULT_CLOUD_API_URL;

  const endpoint =
    options.allowLocalhostHttp && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(rawEndpoint)
      ? rawEndpoint.replace(/\/+$/, "")
      : validateRegistryUrl(rawEndpoint);

  const fetchFn = options.fetchImpl ?? fetch;
  const startRes = await fetchFn(`${endpoint}/v1/auth/device/code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });
  if (!startRes.ok) {
    throw new Error(
      `Failed to start device login (${startRes.status}): ${await startRes.text()}`
    );
  }
  const startData = (await startRes.json()) as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    expires_at?: string;
    interval?: number;
  };

  if (!startData.device_code || !startData.user_code || !startData.verification_uri) {
    throw new Error("Invalid device login response from server.");
  }

  const safeVerificationUri = validateVerificationUri(
    startData.verification_uri,
    Boolean(options.allowLocalhostHttp)
  );
  const browserOpened = options.noBrowser
    ? false
    : tryOpenBrowser(safeVerificationUri, Boolean(options.allowLocalhostHttp));
  if (options.onPrompt) {
    options.onPrompt({
      userCode: startData.user_code,
      verificationUri: safeVerificationUri,
      browserOpened,
    });
  }

  const pollIntervalMs =
    options.pollIntervalMs ?? Math.max(1000, (startData.interval ?? 5) * 1000);
  const deadline =
    Date.now() +
    (options.timeoutMs ??
      (startData.expires_at
        ? Math.max(10_000, Date.parse(startData.expires_at) - Date.now())
        : 10 * 60 * 1000));

  while (Date.now() < deadline) {
    const tokenRes = await fetchFn(`${endpoint}/v1/auth/device/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_code: startData.device_code }),
    });

    const tokenBody = (await tokenRes.json().catch(() => ({}))) as {
      access_token?: string;
      org_slug?: string;
      ed25519_public_key?: string;
      error?: string;
    };

    if (tokenRes.ok && tokenBody.access_token && tokenBody.org_slug) {
      const credentials: StoredCredentials = {
        endpoint,
        orgSlug: tokenBody.org_slug,
        accessToken: tokenBody.access_token,
        ...(tokenBody.ed25519_public_key
          ? { ed25519PublicKey: tokenBody.ed25519_public_key }
          : {}),
        loggedInAt: new Date().toISOString(),
      };
      const credentialsPath = writeStoredCredentials(credentials, options.credentialsPath);
      return { credentials, credentialsPath };
    }

    if (tokenBody.error === "expired_token") {
      throw new Error("Device login expired. Run 'npx railspec login' to try again.");
    }
    if (tokenBody.error && tokenBody.error !== "authorization_pending" && tokenBody.error !== "slow_down") {
      throw new Error(`Device login failed: ${tokenBody.error}`);
    }

    await sleep(pollIntervalMs);
  }

  throw new Error("Device login timed out waiting for browser approval.");
}
