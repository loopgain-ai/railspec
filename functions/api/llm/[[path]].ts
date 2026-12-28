import { handleFetch } from "../../../server/llm-fetch";

interface PagesContext {
  request: Request;
  env: Record<string, string | undefined>;
}

/**
 * Cloudflare Pages Functions catch-all handler for `/api/llm` and `/api/llm/status`.
 * Falls back cleanly to Offline Demo Mode when `LLM_API_KEY` is unset.
 */
export function onRequest(context: PagesContext): Promise<Response> {
  return handleFetch(context.request, context.env);
}
