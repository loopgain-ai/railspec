import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { type IntentGraph, type Lockfile, type LockfilePackage } from "../src/ir/schema";
import { parseIntentYaml } from "../src/ir/yaml";
import { parseLockfileYaml, serializeLockfileYaml } from "../src/ir/lockfile";
import {
  isRegistryRef,
  parseRegistryRef,
  resolveIntentGraph,
  type ResolvedIntentGraph,
} from "../src/ir/resolver";

export const DEFAULT_REGISTRY_URL = "https://registry.railspec.dev";

export function computeSha256Integrity(content: string): string {
  const hex = createHash("sha256").update(content, "utf8").digest("hex");
  return `sha256-${hex}`;
}

export function defaultCacheDir(): string {
  return process.env.RAILSPEC_CACHE_DIR?.trim()
    ? resolve(process.env.RAILSPEC_CACHE_DIR.trim())
    : join(homedir(), ".railspec", "cache");
}

/**
 * Enforces HTTPS for all remote registry endpoints (inv-07: registry_url !startsWith 'http://').
 */
export function validateRegistryUrl(rawUrl: string): string {
  const cleaned = rawUrl.trim().replace(/\/+$/, "");
  if (!cleaned) {
    throw new Error("Registry URL must not be empty.");
  }
  if (cleaned.toLowerCase().startsWith("http://")) {
    throw new Error(
      `Insecure registry URL "${cleaned}" blocked: HTTPS is required for all remote registry endpoints.`
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error(`Invalid registry URL: "${cleaned}"`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported registry protocol "${parsed.protocol}": only https:// is permitted.`
    );
  }
  return cleaned;
}

export function cacheFilePathForIntegrity(
  cacheDir: string,
  integrity: string
): string {
  const hex = integrity.replace(/^sha256-/i, "").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(hex)) {
    throw new Error(`Invalid SHA-256 integrity digest: "${integrity}"`);
  }
  return join(cacheDir, `${hex}.yaml`);
}

function findWorkspaceRootForSpec(specPath: string): string {
  const absSpec = resolve(specPath);
  const specDir = dirname(absSpec);
  // If spec is under <repo>/specs/<name>.intent.yaml, workspace root is parent of specs/
  const parentName = specDir.split(sep).pop();
  if (parentName === "specs") {
    return dirname(specDir);
  }
  return specDir;
}

/**
 * Pure local, zero-network resolution of an IntentGraph from disk (inv-02, edge-03, edge-05, edge-09, edge-10).
 * Reads local relative extends directly from disk, and resolves @org/pack refs strictly from
 * intent.lock.yaml + .railspec/vendor/ or ~/.railspec/cache/ with SHA-256 verification.
 */
export function resolveSpecFromDisk(
  specPath: string,
  options: {
    workspaceRoot?: string;
    cacheDir?: string;
    lockfilePath?: string;
  } = {}
): ResolvedIntentGraph {
  const absSpec = resolve(specPath);
  const workspaceRoot = resolve(
    options.workspaceRoot ?? findWorkspaceRootForSpec(absSpec)
  );
  const cacheDir = options.cacheDir ? resolve(options.cacheDir) : defaultCacheDir();
  const vendorDir = join(workspaceRoot, ".railspec", "vendor");
  const lockfilePath = options.lockfilePath
    ? resolve(options.lockfilePath)
    : join(workspaceRoot, "intent.lock.yaml");

  const rawText = readFileSync(absSpec, "utf8");
  const graph = parseIntentYaml(rawText);

  let lockfile: Lockfile | null = null;
  if (existsSync(lockfilePath)) {
    lockfile = parseLockfileYaml(readFileSync(lockfilePath, "utf8"));
  }

  const relSpecDir = relative(workspaceRoot, dirname(absSpec))
    .split(sep)
    .join("/");
  const baseDir =
    relSpecDir === "" || relSpecDir === "." || relSpecDir.startsWith("..")
      ? ""
      : relSpecDir;

  return resolveIntentGraph(graph, {
    baseDir,
    lockfile,
    sha256: computeSha256Integrity,
    readLocalFile: (relPath: string): string | null => {
      try {
        const realRoot = existsSync(workspaceRoot)
          ? realpathSync(workspaceRoot)
          : workspaceRoot;
        const candidate = resolve(realRoot, relPath);
        if (!existsSync(candidate)) return null;
        const realCandidate = realpathSync(candidate);
        const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;
        if (realCandidate !== realRoot && !realCandidate.startsWith(prefix)) {
          return null;
        }
        return readFileSync(realCandidate, "utf8");
      } catch {
        return null;
      }
    },
    readCachedPack: (integrity: string): string | null => {
      try {
        const vendored = cacheFilePathForIntegrity(vendorDir, integrity);
        if (existsSync(vendored)) {
          return readFileSync(vendored, "utf8");
        }
        const cached = cacheFilePathForIntegrity(cacheDir, integrity);
        if (existsSync(cached)) {
          return readFileSync(cached, "utf8");
        }
        return null;
      } catch {
        return null;
      }
    },
  });
}

function resolveAuthToken(): string | null {
  if (process.env.RAILSPEC_TOKEN?.trim()) {
    return process.env.RAILSPEC_TOKEN.trim();
  }
  const credsPath = join(homedir(), ".railspec", "credentials.json");
  if (existsSync(credsPath)) {
    try {
      const parsed = JSON.parse(readFileSync(credsPath, "utf8")) as {
        accessToken?: unknown;
      };
      if (typeof parsed.accessToken === "string" && parsed.accessToken.trim()) {
        return parsed.accessToken.trim();
      }
    } catch {
      return null;
    }
  }
  return null;
}

export async function syncRegistryPacks(options: {
  specPath: string;
  registryUrl?: string;
  vendor?: boolean;
  cacheDir?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ lockfilePath: string; synced: string[]; lockfile: Lockfile }> {
  const absSpec = resolve(options.specPath);
  const workspaceRoot = findWorkspaceRootForSpec(absSpec);
  const lockfilePath = join(workspaceRoot, "intent.lock.yaml");
  const cacheDir = options.cacheDir ? resolve(options.cacheDir) : defaultCacheDir();
  const vendorDir = join(workspaceRoot, ".railspec", "vendor");
  const registry = validateRegistryUrl(
    options.registryUrl ?? process.env.RAILSPEC_REGISTRY_URL ?? DEFAULT_REGISTRY_URL
  );
  const fetchFn = options.fetchImpl ?? fetch;
  const token = resolveAuthToken();

  const graph = parseIntentYaml(readFileSync(absSpec, "utf8"));
  const registryRefs = (graph.extends ?? []).filter((r) => isRegistryRef(r));

  const existingLock: Lockfile = existsSync(lockfilePath)
    ? parseLockfileYaml(readFileSync(lockfilePath, "utf8"))
    : {
        lockfileVersion: 1,
        resolvedAt: new Date().toISOString(),
        packages: {},
      };

  const nextPackages: Record<string, LockfilePackage> = {
    ...existingLock.packages,
  };
  const synced: string[] = [];

  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  for (const ref of registryRefs) {
    const parsed = parseRegistryRef(ref);
    if (!parsed) continue;
    const [orgWithAt, packName] = parsed.packId.split("/");
    const org = orgWithAt.slice(1);
    const resolveUrl = `${registry}/v1/orgs/${encodeURIComponent(org)}/packs/${encodeURIComponent(packName)}/resolve?range=${encodeURIComponent(parsed.range)}`;

    const res = await fetchFn(resolveUrl, { headers });
    if (!res.ok) {
      throw new Error(
        `Failed to resolve ${ref} from ${registry} (HTTP ${res.status})`
      );
    }
    const meta = (await res.json()) as {
      id: string;
      version: string;
      integrity: string;
      dependencies?: string[];
      downloadUrl?: string;
    };

    const downloadUrl = meta.downloadUrl
      ? validateRegistryUrl(meta.downloadUrl)
      : `${registry}/v1/orgs/${encodeURIComponent(org)}/packs/${encodeURIComponent(packName)}/versions/${encodeURIComponent(meta.version)}`;

    // Only forward Bearer credentials to the same origin as the configured registry
    const sameOriginDownload =
      new URL(downloadUrl).origin === new URL(registry).origin;
    const downloadHeaders: Record<string, string> = sameOriginDownload
      ? headers
      : { Accept: "application/json" };

    const packRes = await fetchFn(downloadUrl, { headers: downloadHeaders });
    if (!packRes.ok) {
      throw new Error(
        `Failed to download ${meta.id}@${meta.version} (HTTP ${packRes.status})`
      );
    }
    const packYaml = await packRes.text();
    const actualIntegrity = computeSha256Integrity(packYaml);
    if (actualIntegrity !== meta.integrity.toLowerCase()) {
      throw new Error(
        `Downloaded pack ${meta.id}@${meta.version} failed SHA-256 verification (expected ${meta.integrity}, got ${actualIntegrity}).`
      );
    }

    // Validate pack schema before caching
    parseIntentYaml(packYaml);

    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      cacheFilePathForIntegrity(cacheDir, actualIntegrity),
      packYaml,
      "utf8"
    );

    if (options.vendor) {
      mkdirSync(vendorDir, { recursive: true });
      writeFileSync(
        cacheFilePathForIntegrity(vendorDir, actualIntegrity),
        packYaml,
        "utf8"
      );
    }

    nextPackages[ref] = {
      id: meta.id,
      version: meta.version,
      integrity: actualIntegrity,
      registry,
      dependencies: meta.dependencies ?? [],
    };
    synced.push(`${meta.id}@${meta.version}`);
  }

  const nextLockfile: Lockfile = {
    lockfileVersion: 1,
    resolvedAt: new Date().toISOString(),
    packages: nextPackages,
  };
  writeFileSync(lockfilePath, serializeLockfileYaml(nextLockfile), "utf8");
  return { lockfilePath, synced, lockfile: nextLockfile };
}

export async function publishPack(options: {
  packPath: string;
  version: string;
  registryUrl?: string;
  overwrite?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ id: string; version: string; integrity: string }> {
  // Enforce inv-06: overwrite == false (published semver versions are strictly immutable)
  if (options.overwrite === true) {
    throw new Error(
      "Overwriting an already-published pack version is forbidden (published semver packs are immutable)."
    );
  }
  const registry = validateRegistryUrl(
    options.registryUrl ?? process.env.RAILSPEC_REGISTRY_URL ?? DEFAULT_REGISTRY_URL
  );
  const rawYaml = readFileSync(resolve(options.packPath), "utf8");
  const packGraph: IntentGraph = parseIntentYaml(rawYaml);
  if (packGraph.kind !== "pack") {
    throw new Error(
      `Cannot publish "${packGraph.id}": only files with kind: "pack" may be published to the registry.`
    );
  }
  const parsedId = parseRegistryRef(packGraph.id);
  if (!parsedId) {
    throw new Error(
      `Pack id "${packGraph.id}" must be scoped as "@<org>/<pack-name>" to publish.`
    );
  }
  const integrity = computeSha256Integrity(rawYaml);
  const [orgWithAt, packName] = parsedId.packId.split("/");
  const org = orgWithAt.slice(1);
  const url = `${registry}/v1/orgs/${encodeURIComponent(org)}/packs/${encodeURIComponent(packName)}/versions`;
  const token = resolveAuthToken();
  const fetchFn = options.fetchImpl ?? fetch;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetchFn(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      version: options.version,
      integrity,
      overwrite: false,
      yaml: rawYaml,
    }),
  });
  if (!res.ok) {
    throw new Error(
      `Publish failed for ${packGraph.id}@${options.version} (HTTP ${res.status})`
    );
  }
  return { id: packGraph.id, version: options.version, integrity };
}
