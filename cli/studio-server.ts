import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { compileToYaml } from "../src/engine/compiler";
import { parseIntentYaml } from "../src/ir/yaml";
import {
  type IntentGraph,
  IntentGraphSchema,
  type WorkspaceSpecEntry,
} from "../src/ir/schema";

const MAX_BODY_BYTES = 512 * 1024;
const SPEC_EXTENSIONS = [".yaml", ".yml"] as const;

export interface LocalStudioServerOptions {
  workspaceRoot: string;
  specPath?: string;
  port?: number;
  htmlPath?: string;
}

export interface LocalStudioServerHandle {
  url: string;
  port: number;
  token: string;
  close: () => Promise<void>;
}

function canonicalizePath(targetPath: string, depth = 0): string {
  if (depth > 20) {
    throw new Error(`Too many symbolic link levels while resolving "${targetPath}"`);
  }
  const abs = resolve(targetPath);
  if (existsSync(abs)) {
    return realpathSync(abs);
  }
  const missingSegments: string[] = [];
  let cursor = abs;
  while (true) {
    try {
      const st = lstatSync(cursor);
      if (st.isSymbolicLink()) {
        const linkTarget = readlinkSync(cursor);
        const resolvedLink = resolve(dirname(cursor), linkTarget);
        const combined =
          missingSegments.length > 0
            ? join(resolvedLink, ...missingSegments)
            : resolvedLink;
        return canonicalizePath(combined, depth + 1);
      }
      break;
    } catch {
      const parent = dirname(cursor);
      if (parent === cursor) break;
      missingSegments.unshift(relative(parent, cursor));
      cursor = parent;
    }
  }
  const realBase = existsSync(cursor) ? realpathSync(cursor) : cursor;
  return join(realBase, ...missingSegments);
}

function isWithinRoot(canonicalTarget: string, canonicalRoot: string): boolean {
  const prefix = canonicalRoot.endsWith(sep)
    ? canonicalRoot
    : `${canonicalRoot}${sep}`;
  return canonicalTarget === canonicalRoot || canonicalTarget.startsWith(prefix);
}

function resolveConfinedSpecPath(rootDir: string, inputPath: string): string {
  const trimmed = inputPath.trim();
  if (!trimmed || trimmed.includes("\0")) {
    throw new Error("Invalid specPath");
  }
  const canonical = canonicalizePath(resolve(rootDir, trimmed));
  if (!isWithinRoot(canonical, rootDir)) {
    throw new Error(`Path "${inputPath}" escapes workspace root "${rootDir}"`);
  }
  const lower = canonical.toLowerCase();
  if (!SPEC_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    throw new Error("specPath must end with .yaml or .yml");
  }
  return canonical;
}

function resolveStudioHtmlPath(override?: string): string | null {
  if (override) {
    const abs = resolve(override);
    if (existsSync(abs)) return abs;
  }
  const envPath =
    process.env.RAILSPEC_STUDIO_APP_HTML ?? process.env.INTENT_STUDIO_APP_HTML;
  if (envPath && existsSync(resolve(envPath))) {
    return resolve(envPath);
  }
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(currentDir, "studio-app.html"),
    join(currentDir, "..", "dist-mcp", "studio-app.html"),
    resolve("dist-mcp/studio-app.html"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function createUninitializedGraph(workspaceRoot: string): IntentGraph {
  const rawName = basename(workspaceRoot) || "workspace";
  const safeId =
    rawName
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[^a-z0-9]+|-+$/g, "")
      .slice(0, 56) || "workspace";
  return {
    version: "0.1",
    id: `${safeId}-core`,
    intent: {
      raw: `Describe the core contract and safety rules for ${rawName}.`,
    },
    bindings: [],
    assertions: [],
    invariants: [],
  };
}

function listWorkspaceSpecs(
  workspaceRoot: string,
  activeSpecPath: string | null
): WorkspaceSpecEntry[] {
  const entries: WorkspaceSpecEntry[] = [];
  const seen = new Set<string>();

  const addCandidate = (candidatePath: string, scope: "repo" | "feature") => {
    if (!existsSync(candidatePath)) return;
    const canonical = canonicalizePath(candidatePath);
    if (seen.has(canonical) || !isWithinRoot(canonical, workspaceRoot)) return;
    seen.add(canonical);
    let id = basename(canonical).replace(/\.intent\.ya?ml$|\.ya?ml$/i, "");
    try {
      const parsed = parseIntentYaml(readFileSync(canonical, "utf8"));
      if (parsed.id) id = parsed.id;
    } catch {
      // Keep filename fallback
    }
    const rel = relative(workspaceRoot, canonical).split(sep).join("/");
    entries.push({
      id,
      path: canonical,
      relativePath: rel,
      scope,
      active: Boolean(activeSpecPath && canonical === activeSpecPath),
    });
  };

  addCandidate(join(workspaceRoot, "intent.yaml"), "repo");
  addCandidate(join(workspaceRoot, "intent.yml"), "repo");

  const specsDir = join(workspaceRoot, "specs");
  if (existsSync(specsDir)) {
    try {
      const files = readdirSync(specsDir)
        .filter((f) => /\.(yaml|yml)$/i.test(f))
        .sort();
      for (const file of files) {
        addCandidate(join(specsDir, file), "feature");
      }
    } catch {
      // Ignore unreadable specs dir
    }
  }

  return entries;
}

function loadStudioStateForSpec(
  workspaceRoot: string,
  canonicalSpecPath: string | null
): {
  issues: unknown[];
  counterexamples: unknown[];
  suggestedInvariants: unknown[];
  finalAudit: unknown;
  stateVersion: number;
} {
  const empty = {
    issues: [],
    counterexamples: [],
    suggestedInvariants: [],
    finalAudit: null,
    stateVersion: 1,
  };
  if (!canonicalSpecPath) return empty;
  const statePath = join(workspaceRoot, ".railspec", "studio-state.json");
  if (!existsSync(statePath)) return empty;
  try {
    const raw = JSON.parse(readFileSync(statePath, "utf8")) as {
      specs?: Record<
        string,
        {
          pushedIssues?: unknown[];
          pushedCounterexamples?: unknown[];
          pushedInvariants?: unknown[];
          pushedFinalAudit?: unknown;
          stateVersion?: number;
        }
      >;
    };
    const rel = (
      relative(workspaceRoot, canonicalSpecPath) || basename(canonicalSpecPath)
    )
      .split(sep)
      .join("/");
    const entry = raw?.specs?.[rel];
    if (!entry) return empty;
    return {
      issues: Array.isArray(entry.pushedIssues) ? entry.pushedIssues : [],
      counterexamples: Array.isArray(entry.pushedCounterexamples)
        ? entry.pushedCounterexamples
        : [],
      suggestedInvariants: Array.isArray(entry.pushedInvariants)
        ? entry.pushedInvariants
        : [],
      finalAudit: entry.pushedFinalAudit ?? null,
      stateVersion:
        typeof entry.stateVersion === "number" &&
        Number.isFinite(entry.stateVersion)
          ? entry.stateVersion
          : 1,
    };
  } catch {
    return empty;
  }
}

function safeTokenMatch(actual: string | undefined, expected: string): boolean {
  if (!actual) return false;
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(hostHeader.trim());
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody, rejectBody) => {
    let bytes = 0;
    let aborted = false;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      if (aborted) return;
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        aborted = true;
        rejectBody(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        const parsed = JSON.parse(text) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          rejectBody(new Error("Expected JSON object body"));
          return;
        }
        resolveBody(parsed as Record<string, unknown>);
      } catch {
        rejectBody(new Error("Invalid JSON body"));
      }
    });
    req.on("error", (err) => {
      if (aborted) return;
      aborted = true;
      rejectBody(err);
    });
  });
}

export async function startLocalStudioServer(
  options: LocalStudioServerOptions
): Promise<LocalStudioServerHandle> {
  const workspaceRoot = canonicalizePath(options.workspaceRoot);
  const htmlPath = resolveStudioHtmlPath(options.htmlPath);
  if (!htmlPath) {
    throw new Error(
      "RailSpec Studio bundle (dist-mcp/studio-app.html) not found. Run `npm run build` first."
    );
  }
  const rawHtml = readFileSync(htmlPath, "utf8");
  const token = randomBytes(32).toString("hex");
  const bootstrapScript = `<script>window.__RAILSPEC_LOCAL_STUDIO__=${JSON.stringify({ token })};</script>`;
  const hydratedHtml = rawHtml.includes("</head>")
    ? rawHtml.replace("</head>", `${bootstrapScript}</head>`)
    : `${bootstrapScript}${rawHtml}`;

  let activeSpecPath: string | null = null;
  if (options.specPath) {
    const confined = resolveConfinedSpecPath(workspaceRoot, options.specPath);
    if (existsSync(confined)) {
      activeSpecPath = confined;
    }
  } else {
    const rootYaml = join(workspaceRoot, "intent.yaml");
    const rootYml = join(workspaceRoot, "intent.yml");
    if (existsSync(rootYaml)) activeSpecPath = canonicalizePath(rootYaml);
    else if (existsSync(rootYml)) activeSpecPath = canonicalizePath(rootYml);
  }

  const buildPayload = (requestedSpecPath?: string | null) => {
    let targetPath = activeSpecPath;
    if (requestedSpecPath) {
      targetPath = resolveConfinedSpecPath(workspaceRoot, requestedSpecPath);
      if (existsSync(targetPath)) {
        activeSpecPath = targetPath;
      }
    } else if (!targetPath) {
      const rootYaml = join(workspaceRoot, "intent.yaml");
      if (existsSync(rootYaml)) {
        targetPath = canonicalizePath(rootYaml);
        activeSpecPath = targetPath;
      }
    }

    const availableSpecs = listWorkspaceSpecs(workspaceRoot, targetPath);
    if (!targetPath || !existsSync(targetPath)) {
      const emptyGraph = createUninitializedGraph(workspaceRoot);
      return {
        initialized: false,
        workspaceRoot,
        specPath: null,
        graph: emptyGraph,
        yaml: compileToYaml(emptyGraph),
        issues: [],
        counterexamples: [],
        suggestedInvariants: [],
        finalAudit: null,
        availableSpecs,
        recentWorkspaces: [],
        stateVersion: 1,
      };
    }

    const rawYaml = readFileSync(targetPath, "utf8");
    const graph = parseIntentYaml(rawYaml);
    const state = loadStudioStateForSpec(workspaceRoot, targetPath);
    return {
      initialized: true,
      workspaceRoot,
      specPath: targetPath,
      graph,
      yaml: rawYaml,
      issues: state.issues,
      counterexamples: state.counterexamples,
      suggestedInvariants: state.suggestedInvariants,
      finalAudit: state.finalAudit,
      availableSpecs,
      recentWorkspaces: [],
      stateVersion: state.stateVersion,
    };
  };

  const server = createServer(async (req, res) => {
    if (!isLoopbackHostHeader(req.headers.host)) {
      sendJson(res, 403, { error: "Forbidden host" });
      return;
    }

    const urlObj = new URL(req.url ?? "/", `http://${req.headers.host}`);

    if (req.method === "GET" && (urlObj.pathname === "/" || urlObj.pathname === "/index.html")) {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": "frame-ancestors 'none'",
      });
      res.end(hydratedHtml);
      return;
    }

    if (urlObj.pathname === "/api/studio/read" && req.method === "GET") {
      const headerToken =
        typeof req.headers["x-railspec-token"] === "string"
          ? req.headers["x-railspec-token"]
          : undefined;
      if (!safeTokenMatch(headerToken, token)) {
        sendJson(res, 401, { error: "Unauthorized" });
        return;
      }
      try {
        const requested = urlObj.searchParams.get("specPath");
        sendJson(res, 200, buildPayload(requested));
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (urlObj.pathname === "/api/studio/write" && req.method === "POST") {
      const headerToken =
        typeof req.headers["x-railspec-token"] === "string"
          ? req.headers["x-railspec-token"]
          : undefined;
      if (!safeTokenMatch(headerToken, token)) {
        sendJson(res, 401, { error: "Unauthorized" });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const parsedGraph = IntentGraphSchema.parse(body.graph);
        const targetSpecInput =
          typeof body.specPath === "string" && body.specPath.trim()
            ? body.specPath.trim()
            : activeSpecPath ?? join(workspaceRoot, "intent.yaml");
        const targetPath = resolveConfinedSpecPath(workspaceRoot, targetSpecInput);
        mkdirSync(dirname(targetPath), { recursive: true });
        const yamlText = compileToYaml(parsedGraph);
        writeFileSync(targetPath, yamlText, "utf8");
        activeSpecPath = targetPath;
        sendJson(res, 200, buildPayload(targetPath));
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort =
    addr && typeof addr === "object" ? addr.port : (options.port ?? 0);
  const url = `http://127.0.0.1:${actualPort}`;

  return {
    url,
    port: actualPort,
    token,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
      }),
  };
}
