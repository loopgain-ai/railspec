import { handleFetch } from "../../api/subscribe";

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
