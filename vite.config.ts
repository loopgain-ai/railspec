import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import {
  getLlmProxyStatus,
  handleLlmProxyRequest,
  type LlmProxyConfig,
} from "./server/llm-proxy";
import {
  handleSubscribeRequest,
  type SubscribeConfig,
} from "./server/subscribe";
import { handleUnsubscribeRequest } from "./server/unsubscribe";

const MAX_BODY_BYTES = 128 * 1024;

class HttpBodyError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
  }
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let aborted = false;

    req.on("data", (chunk: Buffer) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        aborted = true;
        reject(new HttpBodyError("Request body too large", 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (aborted) return;
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new HttpBodyError("Invalid JSON body", 400));
      }
    });

    req.on("error", (err) => {
      if (aborted) return;
      aborted = true;
      reject(err);
    });
  });
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: Record<string, unknown>
) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

function createLlmMiddleware(
  config: LlmProxyConfig,
  subscribeConfig: SubscribeConfig
) {
  return async (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void
  ) => {
    const urlPath = (req.url ?? "").split("?")[0];
    if (urlPath === "/api/llm/status" && req.method === "GET") {
      sendJson(res, 200, getLlmProxyStatus(config));
      return;
    }

    if (urlPath === "/api/subscribe") {
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const result = await handleSubscribeRequest(body, subscribeConfig);
        sendJson(res, result.status, result.body);
      } catch (err) {
        const status = err instanceof HttpBodyError ? err.statusCode : 400;
        sendJson(res, status, {
          error: err instanceof Error ? err.message : "Invalid request",
        });
      }
      return;
    }

    if (urlPath === "/api/unsubscribe") {
      const parsed = new URL(req.url ?? "/api/unsubscribe", "http://localhost");
      const result = await handleUnsubscribeRequest(
        {
          method: req.method ?? "GET",
          email: parsed.searchParams.get("email"),
          list: parsed.searchParams.get("list"),
          token: parsed.searchParams.get("token"),
        },
        subscribeConfig
      );
      res.statusCode = result.status;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.end(result.html);
      return;
    }

    if (urlPath !== "/api/llm") {
      next();
      return;
    }

    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    try {
      const body = await readJsonBody(req);
      const result = await handleLlmProxyRequest(body, config);
      sendJson(res, result.status, result.body);
    } catch (err) {
      const status = err instanceof HttpBodyError ? err.statusCode : 400;
      sendJson(res, status, {
        error: err instanceof Error ? err.message : "Invalid request",
      });
    }
  };
}

function llmProxyPlugin(
  config: LlmProxyConfig,
  subscribeConfig: SubscribeConfig
): Plugin {
  const middleware = createLlmMiddleware(config, subscribeConfig);
  return {
    name: "railspec-llm-proxy",
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      // Serve flat prerendered dist/<route>.html for clean URLs and 308 trailing-slash URLs (matching Vercel cleanUrls + trailingSlash: false)
      server.middlewares.use((req, res, next) => {
        if (req.method === "GET" && req.url) {
          const [pathname, query = ""] = req.url.split("?");
          if (pathname.length > 1 && !pathname.startsWith("/api/")) {
            const clean = pathname.replace(/\/+$/, "");
            if (clean && !path.extname(clean)) {
              const flatCandidate = path.resolve("dist", `${clean.slice(1)}.html`);
              if (existsSync(flatCandidate)) {
                if (pathname.endsWith("/")) {
                  res.statusCode = 308;
                  res.setHeader("Location", `${clean}${query ? `?${query}` : ""}`);
                  res.end();
                  return;
                }
                req.url = `${clean}.html${query ? `?${query}` : ""}`;
              }
            }
          }
        }
        next();
      });
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const proxyConfig: LlmProxyConfig = {
    apiKey: env.LLM_API_KEY,
    baseUrl: env.LLM_BASE_URL,
    model: env.LLM_MODEL,
  };
  const subscribeConfig: SubscribeConfig = {
    apiKey: env.RESEND_API_KEY,
    segmentId: env.RESEND_SEGMENT_ID ?? env.RESEND_AUDIENCE_ID,
    teamsSegmentId: env.RESEND_TEAMS_SEGMENT_ID,
    fromEmail: env.RESEND_FROM_EMAIL,
    notifyEmail: env.RESEND_NOTIFY_EMAIL,
    unsubscribeSecret: env.UNSUBSCRIBE_SECRET,
  };

  return {
    define: {
      __RAILSPEC_MCP_APP__: false,
    },
    plugins: [react(), tailwindcss(), llmProxyPlugin(proxyConfig, subscribeConfig)],
  };
});
