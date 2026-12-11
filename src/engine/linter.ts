import { type AmbiguityIssue, LintResponseSchema } from "../ir/schema";

export function sortLintSuggestions<
  T extends { label: string; recommended?: boolean },
>(suggestions: T[]): T[] {
  return [...suggestions].sort((a, b) => {
    const aRec = Boolean(a.recommended) || /\(recommended\)/i.test(a.label);
    const bRec = Boolean(b.recommended) || /\(recommended\)/i.test(b.label);
    return Number(bRec) - Number(aRec);
  });
}

function locatePhrases(
  raw: string,
  issues: Omit<AmbiguityIssue, "start" | "end">[]
): AmbiguityIssue[] {
  const located: AmbiguityIssue[] = [];
  for (const issue of issues) {
    const start = raw.indexOf(issue.phrase);
    if (start === -1) continue;
    const end = start + issue.phrase.length;
    const overlaps = located.some((l) => start < l.end && end > l.start);
    if (!overlaps) {
      located.push({
        ...issue,
        suggestions: sortLintSuggestions(issue.suggestions),
        start,
        end,
      });
    }
  }
  return located.sort((a, b) => a.start - b.start);
}

// Built-in offline fallback so the app works immediately without an API key
function runOfflineDemoLinter(raw: string): AmbiguityIssue[] {
  const demoRules: Omit<AmbiguityIssue, "start" | "end">[] = [
    {
      phrase: "active users",
      reason: '"Active" has no time window or status filter.',
      suggestions: [
        {
          label: "Logged in within 7 days",
          type: "query_filter",
          schema_ref: "db.users.last_login_at",
          definition:
            "last_login_at >= NOW() - INTERVAL '7 days' AND status = 'trial'",
          recommended: true,
        },
        {
          label: "At least 1 event in 14 days",
          type: "query_filter",
          schema_ref: "db.events",
          definition:
            "COUNT(events WHERE created_at >= NOW() - INTERVAL '14 days') >= 1",
        },
      ],
    },
    {
      phrase: "almost over",
      reason: "No exact threshold before trial expiration.",
      suggestions: [
        {
          label: "Within 48 hours of expiry",
          type: "threshold",
          schema_ref: "db.users.trial_ends_at",
          definition:
            "trial_ends_at BETWEEN NOW() AND NOW() + INTERVAL '48 hours'",
          recommended: true,
        },
        {
          label: "Exactly 3 days remaining",
          type: "threshold",
          schema_ref: "db.users.trial_ends_at",
          definition: "DATE(trial_ends_at) = CURRENT_DATE + INTERVAL '3 days'",
        },
      ],
    },
    {
      phrase: "Notify",
      reason: "Channel, template, and deduplication are unspecified.",
      suggestions: [
        {
          label: "Send transactional email (deduped)",
          type: "action",
          schema_ref: "email.send_template",
          definition: "template='trial_ending_v2', dedupe_key=user_id+':trial_48h'",
          recommended: true,
        },
        {
          label: "In-app banner + push",
          type: "action",
          schema_ref: "notifications.dispatch",
          definition: "channels=['in_app', 'push'], priority='normal'",
        },
      ],
    },
    {
      phrase: "immediately",
      reason: "Unclear whether synchronous or queued SLA.",
      suggestions: [
        {
          label: "Synchronous (< 2s timeout)",
          type: "threshold",
          definition: "execution_mode='sync', timeout_ms=2000",
        },
        {
          label: "Async queue (< 60s SLA)",
          type: "threshold",
          definition: "execution_mode='async', max_delay_seconds=60",
          recommended: true,
        },
      ],
    },
    {
      phrase: "large refunds",
      reason: "No dollar threshold defined.",
      suggestions: [
        {
          label: "Over $250 USD",
          type: "threshold",
          schema_ref: "payments.amount_cents",
          definition: "amount_cents > 25000 AND currency = 'USD'",
          recommended: true,
        },
        {
          label: "Over 50% of order total",
          type: "threshold",
          schema_ref: "orders.total_cents",
          definition: "refund_cents > (order_total_cents * 0.5)",
        },
      ],
    },
  ];

  const matched = demoRules.filter((r) => raw.includes(r.phrase));
  return locatePhrases(raw, matched);
}

export async function getLlmProxyStatus(): Promise<{
  configured: boolean;
  model?: string;
}> {
  try {
    const res = await fetch("/api/llm/status");
    if (!res.ok) return { configured: false };
    const data = (await res.json()) as { configured?: boolean; model?: string };
    return { configured: Boolean(data.configured), model: data.model };
  } catch {
    return { configured: false };
  }
}

export async function lintIntent(
  raw: string,
  schemaContext: string
): Promise<{ issues: AmbiguityIssue[]; mode: "llm" | "demo" }> {
  let res: Response;
  try {
    res = await fetch("/api/llm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ task: "lint", raw, schemaContext }),
    });
  } catch {
    return { issues: runOfflineDemoLinter(raw), mode: "demo" };
  }

  if (res.status === 404 || res.status === 405) {
    return { issues: runOfflineDemoLinter(raw), mode: "demo" };
  }

  let data: {
    mode?: string;
    issues?: unknown;
    error?: string;
  };
  try {
    data = (await res.json()) as {
      mode?: string;
      issues?: unknown;
      error?: string;
    };
  } catch {
    if (!res.ok) {
      return { issues: runOfflineDemoLinter(raw), mode: "demo" };
    }
    throw new Error(`Invalid JSON response from LLM proxy (${res.status})`);
  }

  if (!res.ok) {
    throw new Error(data.error || `LLM proxy request failed (${res.status})`);
  }

  if (data.mode !== "llm") {
    return { issues: runOfflineDemoLinter(raw), mode: "demo" };
  }

  const parsed = LintResponseSchema.parse({ issues: data.issues });
  return { issues: locatePhrases(raw, parsed.issues), mode: "llm" };
}
