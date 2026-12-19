import {
  handleUnsubscribeRequest,
  type UnsubscribeConfig,
} from "../server/unsubscribe";

const HTML_SECURITY_HEADERS: Record<string, string> = {
  "Content-Type": "text/html; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

function readProcessEnv(): Record<string, string | undefined> {
  if (typeof process !== "undefined" && process.env) {
    return process.env;
  }
  return {};
}

/**
 * Standard Fetch API handler for GET / POST /api/unsubscribe on Cloudflare
 * Pages Functions, Cloudflare Workers, or Vercel Functions.
 */
export async function handleUnsubscribeFetch(
  request: Request,
  env?: Record<string, string | undefined>,
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  const url = new URL(request.url);
  const email = url.searchParams.get("email");
  const list = url.searchParams.get("list");
  const token = url.searchParams.get("token");

  const sourceEnv =
    env && Object.keys(env).length > 0 ? env : readProcessEnv();
  const config: UnsubscribeConfig = {
    apiKey: sourceEnv.RESEND_API_KEY,
    segmentId: sourceEnv.RESEND_SEGMENT_ID ?? sourceEnv.RESEND_AUDIENCE_ID,
    teamsSegmentId: sourceEnv.RESEND_TEAMS_SEGMENT_ID,
    unsubscribeSecret: sourceEnv.UNSUBSCRIBE_SECRET,
  };

  const result = await handleUnsubscribeRequest(
    {
      method: request.method,
      email,
      list,
      token,
    },
    config,
    fetchImpl
  );

  const headers: Record<string, string> = { ...HTML_SECURITY_HEADERS };
  if (result.status === 405) {
    headers.Allow = "GET, POST";
  }

  return new Response(result.html, {
    status: result.status,
    headers,
  });
}

// Vercel Functions Web Standard handlers
export function GET(request: Request): Promise<Response> {
  return handleUnsubscribeFetch(request);
}

export function POST(request: Request): Promise<Response> {
  return handleUnsubscribeFetch(request);
}

// Cloudflare Workers default export
export default {
  fetch: handleUnsubscribeFetch,
};
