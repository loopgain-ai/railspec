import { handleFetch } from "../../server/subscribe-fetch";

interface PagesContext {
  request: Request;
  env: Record<string, string | undefined>;
}

/**
 * Cloudflare Pages Function handler for `POST /api/subscribe`.
 */
export function onRequest(context: PagesContext): Promise<Response> {
  return handleFetch(context.request, context.env);
}
