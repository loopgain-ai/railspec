import {
  getLlmProxyStatus,
  handleLlmProxyRequest,
  type LlmProxyConfig,
} from "../server/llm-proxy";

export const MAX_BODY_BYTES = 128 * 1024;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 30;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

const API_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

function jsonResponse(payload: unknown, status: number): Response {
  return Response.json(payload, {
    status,
    headers: API_SECURITY_HEADERS,
  });
}

function readProcessEnv(): Record<string, string | undefined> {
  if (typeof process !== "undefined" && process.env) {
    return process.env;
  }
  return {};
}

function timingSafeEqualString(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

function getClientKey(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]?.trim() || "unknown";
  return "local";
}

function checkRateLimit(clientKey: string, now = Date.now()): boolean {
  if (rateBuckets.size > 1000) {
    for (const [key, bucket] of rateBuckets) {
      if (bucket.resetAt <= now) rateBuckets.delete(key);
    }
  }
  const existing = rateBuckets.get(clientKey);
  if (!existing || existing.resetAt <= now) {
    rateBuckets.set(clientKey, {
      count: 1,
      resetAt: now + RATE_LIMIT_WINDOW_MS,
    });
    return true;
  }
  if (existing.count >= RATE_LIMIT_MAX_REQUESTS) {
    return false;
  }
  existing.count += 1;
  return true;
}

/**
 * Standard Fetch API handler for deploying the server-side LLM proxy
 * on Cloudflare Workers/Pages, Vercel Functions, or Deno Deploy.
 *
 * Keeps LLM_API_KEY strictly on the server so it is never bundled into client JS.
 */
export async function handleFetch(
  request: Request,
  env?: Record<string, string | undefined>
): Promise<Response> {
  const sourceEnv =
    env && Object.keys(env).length > 0 ? env : readProcessEnv();
  const config: LlmProxyConfig = {
    apiKey: sourceEnv.LLM_API_KEY,
    baseUrl: sourceEnv.LLM_BASE_URL,
    model: sourceEnv.LLM_MODEL,
  };

  const url = new URL(request.url);
  if (
    request.method === "GET" &&
    (url.pathname.endsWith("/status") ||
      url.searchParams.get("action") === "status")
  ) {
    return jsonResponse(getLlmProxyStatus(config), 200);
  }

  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  // Optional shared-secret bearer auth when deployed publicly with LLM_API_KEY
  const requiredAuthToken = sourceEnv.LLM_PROXY_AUTH_TOKEN?.trim();
  if (requiredAuthToken) {
    const authHeader = request.headers.get("authorization") ?? "";
    const expectedHeader = `Bearer ${requiredAuthToken}`;
    if (!timingSafeEqualString(authHeader, expectedHeader)) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
  }

  // Enforce per-IP rate limit whenever live LLM key is configured
  if (config.apiKey?.trim() && !checkRateLimit(getClientKey(request))) {
    return jsonResponse({ error: "Rate limit exceeded" }, 429);
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
      return jsonResponse({ error: "Request body too large" }, 413);
    }
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return jsonResponse({ error: "Unable to read request body" }, 400);
  }

  const actualBytes = new TextEncoder().encode(rawText).length;
  if (actualBytes > MAX_BODY_BYTES) {
    return jsonResponse({ error: "Request body too large" }, 413);
  }

  let body: unknown;
  try {
    body = rawText ? JSON.parse(rawText) : {};
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const result = await handleLlmProxyRequest(body, config);
  return jsonResponse(result.body, result.status);
}

// Vercel Functions Web Standard handlers
export function GET(request: Request): Promise<Response> {
  return handleFetch(request);
}

export function POST(request: Request): Promise<Response> {
  return handleFetch(request);
}

// Cloudflare Workers default export
export default {
  fetch: handleFetch,
};
