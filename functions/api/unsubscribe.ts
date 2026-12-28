import { handleUnsubscribeFetch } from "../../server/unsubscribe-fetch";

interface PagesContext {
  request: Request;
  env: Record<string, string | undefined>;
}

/**
 * Cloudflare Pages Function handler for `GET` / `POST /api/unsubscribe`.
 */
export function onRequest(context: PagesContext): Promise<Response> {
  return handleUnsubscribeFetch(context.request, context.env);
}
