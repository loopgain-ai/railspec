import {
  handleSubscribeRequest,
  type SubscribeConfig,
} from "../server/subscribe";

export const MAX_BODY_BYTES = 4 * 1024;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 5;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

const API_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

function jsonResponse(
  payload: unknown,
  status: number,
  extraHeaders?: Record<string, string>
): Response {
  return Response.json(payload, {
    status,
    headers: extraHeaders
      ? { ...API_SECURITY_HEADERS, ...extraHeaders }
      : API_SECURITY_HEADERS,
  });
}

function readProcessEnv(): Record<string, string | undefined> {
  if (typeof process !== "undefined" && process.env) {
    return process.env;
  }
  return {};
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

export function resetSubscribeRateLimitForTests(): void {
  rateBuckets.clear();
}

/**
 * Standard Fetch API handler for POST /api/subscribe on Cloudflare Pages
 * Functions, Cloudflare Workers, or Vercel Functions.
 */
export async function handleFetch(
  request: Request,
  env?: Record<string, string | undefined>,
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405, {
      Allow: "POST",
    });
  }

  if (!checkRateLimit(getClientKey(request))) {
    return jsonResponse(
      { error: "Too many signup attempts. Please try again in a minute." },
      429,
      { "Retry-After": "60" }
    );
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
      return jsonResponse({ error: "Request body too large." }, 413);
    }
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return jsonResponse({ error: "Unable to read request body." }, 400);
  }

  const actualBytes = new TextEncoder().encode(rawText).length;
  if (actualBytes > MAX_BODY_BYTES) {
    return jsonResponse({ error: "Request body too large." }, 413);
  }

  let body: unknown;
  try {
    body = rawText ? JSON.parse(rawText) : {};
  } catch {
    return jsonResponse({ error: "Invalid JSON body." }, 400);
  }

  const sourceEnv =
    env && Object.keys(env).length > 0 ? env : readProcessEnv();
  const config: SubscribeConfig = {
    apiKey: sourceEnv.RESEND_API_KEY,
    segmentId: sourceEnv.RESEND_SEGMENT_ID ?? sourceEnv.RESEND_AUDIENCE_ID,
    teamsSegmentId: sourceEnv.RESEND_TEAMS_SEGMENT_ID,
    fromEmail: sourceEnv.RESEND_FROM_EMAIL,
    notifyEmail: sourceEnv.RESEND_NOTIFY_EMAIL,
    unsubscribeSecret: sourceEnv.UNSUBSCRIBE_SECRET,
  };

  const result = await handleSubscribeRequest(body, config, fetchImpl);
  return jsonResponse(result.body, result.status);
}

// Vercel Functions Web Standard handler
export function POST(request: Request): Promise<Response> {
  return handleFetch(request);
}

// Cloudflare Workers default export
export default {
  fetch: handleFetch,
};
