import { z } from "zod";
import { IntentGraphSchema, LintResponseSchema } from "../src/ir/schema";

const UPSTREAM_TIMEOUT_MS = 15_000;
const UPSTREAM_MAX_TOKENS = 4096;

const CounterexampleOptionSchema = z.object({
  label: z.string().max(300),
  expected: z.record(z.string(), z.unknown()),
  recommended: z.boolean().optional(),
  rationale: z.string().max(500).optional(),
});

const CounterexampleCaseSchema = z.object({
  id: z.string().max(64),
  scenario: z.string().max(500),
  question: z.string().max(1000),
  binding_id: z.string().max(64).optional(),
  input: z.record(z.string(), z.unknown()),
  options: z.array(CounterexampleOptionSchema).min(2).max(6),
});

const CounterexampleResponseSchema = z.object({
  cases: z.array(CounterexampleCaseSchema).min(1).max(30),
});

const LINT_SYSTEM_PROMPT = `You are an Ambiguity Linter for software specifications.
Analyze the user's plain-English intent and optional schema context.
Exhaustively find EVERY ambiguous phrase in the intent — vague words, undefined thresholds, ambiguous nouns/entities, implicit scopes, or unspecified actions (e.g., "active users", "almost over", "notify", "recent", "fast") — as many as are genuinely ambiguous, without stopping at an arbitrary count (do not cap at 3-5).
Before returning, self-check the entire intent from start to finish so no ambiguous wording is missed.
Return STRICT JSON matching this shape:
{
  "issues": [
    {
      "phrase": "exact substring from the intent",
      "reason": "short explanation of why this is ambiguous",
      "suggestions": [
        {
          "label": "Short human label",
          "type": "query_filter | threshold | action | entity | custom",
          "schema_ref": "optional table.column or tool name",
          "definition": "exact unambiguous rule or expression",
          "recommended": true,
          "rationale": "optional brief reason why this option is recommended"
        }
      ]
    }
  ]
}
Provide 2-3 concrete suggestions per issue. Mark the single best/safest suggestion for each issue with "recommended": true (and put it first). Never overlap phrases.`;

const COUNTEREXAMPLE_SYSTEM_PROMPT = `You are a Formal Verification & Edge-Case Engineer.
Given a user's IntentGraph (raw intent, resolved bindings, existing assertions, and optional schema), generate all tricky, realistic edge-case scenarios required to thoroughly cover every binding, boundary condition, and failure mode (as many as are genuinely needed, without stopping at an arbitrary count).

Coverage rules:
- Cover every binding with at least 1–2 scenarios plus cross-binding interactions.
- Systematically sweep relevant failure modes: boundary/off-by-one thresholds, null/empty/malformed inputs, retries/idempotency/duplicates, concurrency/stale state, timezone/currency/unit mismatches, permission/role bypasses, and partial/upstream failures.
- Skip scenarios already covered by existing assertions[].
- Before returning, self-check that no binding or critical failure mode is left uncovered.

Return STRICT JSON matching this shape:
{
  "cases": [
    {
      "id": "edge-01",
      "scenario": "Short title of the edge case",
      "question": "Clear question asking the user what should happen",
      "binding_id": "optional binding id like bind-1",
      "input": { "key": "concrete example values" },
      "options": [
        { "label": "Short action label", "expected": { "action": "skip", "reason": "..." }, "recommended": true, "rationale": "brief reason why this is safest" },
        { "label": "Alternative label", "expected": { "action": "notify", "template": "..." } }
      ]
    }
  ]
}
Keep inputs concrete and options mutually exclusive (2-3 options per case), marking the safest/best option with "recommended": true.`;

const ProxyRequestSchema = z.discriminatedUnion("task", [
  z.object({
    task: z.literal("lint"),
    raw: z.string().min(1).max(8000),
    schemaContext: z.string().max(16000).optional(),
  }),
  z.object({
    task: z.literal("counterexamples"),
    graph: IntentGraphSchema,
  }),
]);

export interface LlmProxyConfig {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface LlmProxyResult {
  status: number;
  body: Record<string, unknown>;
}

const LOCALHOST_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function validateUpstreamBaseUrl(rawUrl: string): string {
  const cleaned = rawUrl.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error("Invalid LLM_BASE_URL");
  }
  if (parsed.protocol === "https:") {
    return cleaned;
  }
  if (parsed.protocol === "http:" && LOCALHOST_HOSTS.has(parsed.hostname)) {
    return cleaned;
  }
  throw new Error(
    "LLM_BASE_URL must use https:// (http:// is only permitted for localhost)"
  );
}

export function getLlmProxyStatus(config: LlmProxyConfig) {
  return {
    configured: Boolean(config.apiKey?.trim()),
    model: config.model?.trim() || "gpt-4o-mini",
  };
}

export async function handleLlmProxyRequest(
  rawBody: unknown,
  config: LlmProxyConfig,
  fetchImpl: typeof fetch = fetch
): Promise<LlmProxyResult> {
  const parsedReq = ProxyRequestSchema.safeParse(rawBody);
  if (!parsedReq.success) {
    return {
      status: 400,
      body: {
        error: "Invalid request payload",
        details: parsedReq.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
    };
  }

  const apiKey = config.apiKey?.trim();
  if (!apiKey) {
    return {
      status: 200,
      body: { mode: "demo", configured: false },
    };
  }

  let baseUrl: string;
  try {
    baseUrl = validateUpstreamBaseUrl(
      config.baseUrl?.trim() || "https://api.openai.com/v1"
    );
  } catch {
    return {
      status: 500,
      body: {
        error: "Server LLM proxy base URL configuration is invalid",
      },
    };
  }

  const model = config.model?.trim() || "gpt-4o-mini";
  const maxTokens =
    typeof config.maxTokens === "number" &&
    Number.isFinite(config.maxTokens) &&
    config.maxTokens > 0
      ? Math.min(8192, Math.floor(config.maxTokens))
      : UPSTREAM_MAX_TOKENS;
  const timeoutMs =
    typeof config.timeoutMs === "number" &&
    Number.isFinite(config.timeoutMs) &&
    config.timeoutMs > 0
      ? config.timeoutMs
      : UPSTREAM_TIMEOUT_MS;

  const req = parsedReq.data;
  const messages =
    req.task === "lint"
      ? [
          { role: "system", content: LINT_SYSTEM_PROMPT },
          {
            role: "user",
            content: `INTENT:\n${req.raw}\n\nSCHEMA CONTEXT:\n${req.schemaContext || "None provided"}`,
          },
        ]
      : [
          { role: "system", content: COUNTEREXAMPLE_SYSTEM_PROMPT },
          {
            role: "user",
            content: JSON.stringify(
              {
                intent: req.graph.intent,
                bindings: req.graph.bindings,
                assertions: req.graph.assertions,
              },
              null,
              2
            ),
          },
        ];

  let upstreamRes: Response;
  try {
    upstreamRes = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        response_format: { type: "json_object" },
        messages,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return {
      status: 502,
      body: {
        error: "Upstream LLM connection failed or timed out",
      },
    };
  }

  if (!upstreamRes.ok) {
    return {
      status: 502,
      body: {
        error: "Upstream LLM request failed",
      },
    };
  }

  try {
    const data = (await upstreamRes.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = data.choices?.[0]?.message?.content;
    if (!content) {
      return {
        status: 502,
        body: { error: "Upstream LLM returned an empty response" },
      };
    }

    const json = JSON.parse(content);
    if (req.task === "lint") {
      const validated = LintResponseSchema.parse(json);
      return {
        status: 200,
        body: { mode: "llm", issues: validated.issues },
      };
    }

    const validated = CounterexampleResponseSchema.parse(json);
    return {
      status: 200,
      body: { mode: "llm", cases: validated.cases },
    };
  } catch {
    return {
      status: 502,
      body: {
        error: "Upstream LLM returned invalid structured output",
      },
    };
  }
}
