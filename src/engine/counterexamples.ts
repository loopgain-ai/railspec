import { z } from "zod";
import { type IntentGraph } from "../ir/schema";

export const CounterexampleOptionSchema = z.object({
  label: z.string(),
  expected: z.record(z.string(), z.unknown()),
  recommended: z.boolean().optional(),
  rationale: z.string().optional(),
});

export const CounterexampleCaseSchema = z.object({
  id: z.string(),
  scenario: z.string(),
  question: z.string(),
  binding_id: z.string().optional(),
  input: z.record(z.string(), z.unknown()),
  options: z.array(CounterexampleOptionSchema).min(2),
});

const CounterexampleResponseSchema = z.object({
  cases: z.array(CounterexampleCaseSchema).min(1),
});

export type CounterexampleCase = z.infer<typeof CounterexampleCaseSchema>;

function runOfflineDemoCounterexamples(graph: IntentGraph): CounterexampleCase[] {
  const findBindingId = (needle: string): string | undefined =>
    graph.bindings.find((b) =>
      b.phrase.toLowerCase().includes(needle.toLowerCase())
    )?.id;

  if (graph.id === "refund-approval") {
    const largeRefundsId = findBindingId("large refunds") ?? "bind-1";
    const immediatelyId = findBindingId("immediately");
    return [
      {
        id: "edge-01",
        scenario: "Split partial refunds totaling over threshold",
        binding_id: largeRefundsId,
        question:
          "A customer requests three $100 refunds in 24h on a $400 order. Flag it?",
        input: {
          refund_cents: 10000,
          prior_24h_refunds_cents: 20000,
          order_total_cents: 40000,
        },
        options: [
          {
            label: "Flag based on cumulative 24h total",
            expected: { action: "flag_for_finance", rule: "cumulative_24h" },
            recommended: true,
            rationale: "Prevents splitting a large refund into smaller chunks to evade review.",
          },
          {
            label: "Evaluate each refund independently",
            expected: { action: "auto_approve" },
          },
        ],
      },
      {
        id: "edge-02",
        scenario: "Non-USD currency near threshold",
        binding_id: largeRefundsId,
        question:
          "A refund is $260 CAD (~$190 USD). How should the threshold apply?",
        input: {
          amount_cents: 26000,
          currency: "CAD",
          usd_equivalent_cents: 19000,
        },
        options: [
          {
            label: "Convert to USD before checking",
            expected: { action: "auto_approve", normalized_usd_cents: 19000 },
            recommended: true,
            rationale: "Applies consistent USD value thresholds across currencies.",
          },
          {
            label: "Flag any currency over 250 units",
            expected: { action: "flag_for_finance" },
          },
        ],
      },
      {
        id: "edge-03",
        scenario: "Refund initiated by an internal admin",
        binding_id: immediatelyId ?? largeRefundsId,
        question:
          "A support manager manually issues a $500 refund. Still require finance review?",
        input: {
          amount_cents: 50000,
          currency: "USD",
          initiated_by_role: "support_manager",
        },
        options: [
          {
            label: "Always require finance review",
            expected: { action: "flag_for_finance" },
            recommended: true,
            rationale: "Maintains separation of duties even for internal manager actions.",
          },
          {
            label: "Bypass review for managers",
            expected: { action: "auto_approve", audit_log: true },
          },
        ],
      },
    ];
  }

  // Default demo: trial-expiry-notifier (or any custom prompt without API key)
  const notifyId = findBindingId("notify");
  const activeUsersId = findBindingId("active users");
  const almostOverId = findBindingId("almost over");
  return [
    {
      id: "edge-01",
      scenario: "User already upgraded to a paid plan",
      binding_id: activeUsersId,
      question:
        "User upgraded 1 hour ago, but their original trial_ends_at is still within 48h.",
      input: {
        status: "active_paid",
        last_login_at: "-2h",
        trial_ends_at: "+24h",
      },
      options: [
        {
          label: "Skip notification",
          expected: { action: "skip", reason: "already_paid" },
          recommended: true,
          rationale: "Avoids confusing paying customers with a trial-ending email.",
        },
        {
          label: "Send welcome-to-paid instead",
          expected: { action: "send_email", template: "paid_welcome" },
        },
      ],
    },
    {
      id: "edge-02",
      scenario: "User unsubscribed from marketing emails",
      binding_id: notifyId,
      question:
        "Trial ends in 24h, but user has opted out of marketing communications.",
      input: { status: "trial", trial_ends_at: "+24h", marketing_opt_in: false },
      options: [
        {
          label: "Send anyway (transactional)",
          expected: { action: "send_email", category: "transactional" },
        },
        {
          label: "Skip email, show in-app banner",
          expected: { action: "in_app_banner_only" },
          recommended: true,
          rationale: "Respects email opt-out while still informing the user in-product.",
        },
        {
          label: "Skip all notifications",
          expected: { action: "skip", reason: "unsubscribed" },
        },
      ],
    },
    {
      id: "edge-03",
      scenario: "Trial already expired 5 minutes ago",
      binding_id: almostOverId,
      question:
        "A delayed cron job runs 5 minutes past trial_ends_at. Still send the warning?",
      input: { status: "trial", last_login_at: "-1d", trial_ends_at: "-5m" },
      options: [
        {
          label: "Skip (window missed)",
          expected: { action: "skip", reason: "already_expired" },
          recommended: true,
          rationale: "Prevents sending a 'trial ending soon' warning after expiry.",
        },
        {
          label: "Send 'trial expired' recovery email",
          expected: { action: "send_email", template: "trial_expired_v1" },
        },
      ],
    },
    {
      id: "edge-04",
      scenario: "User extended trial via support",
      binding_id: notifyId,
      question:
        "User received the 48h warning yesterday, then support extended their trial by 14 days.",
      input: {
        status: "trial",
        trial_ends_at: "+15d",
        prior_dedupe_key: "u123:trial_48h",
      },
      options: [
        {
          label: "Reset dedupe key for new end date",
          expected: {
            action: "allow_future_notify",
            dedupe_key: "u123:trial_48h:new_date",
          },
          recommended: true,
          rationale: "Ensures users still get notified before their newly extended trial ends.",
        },
        {
          label: "Never notify same user twice",
          expected: { action: "skip", reason: "dedupe_locked" },
        },
      ],
    },
  ];
}

export async function generateCounterexamples(
  graph: IntentGraph
): Promise<{ cases: CounterexampleCase[]; mode: "llm" | "demo" }> {
  let res: Response;
  try {
    res = await fetch("/api/llm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ task: "counterexamples", graph }),
    });
  } catch {
    return { cases: runOfflineDemoCounterexamples(graph), mode: "demo" };
  }

  if (res.status === 404 || res.status === 405) {
    return { cases: runOfflineDemoCounterexamples(graph), mode: "demo" };
  }

  let data: {
    mode?: string;
    cases?: unknown;
    error?: string;
  };
  try {
    data = (await res.json()) as {
      mode?: string;
      cases?: unknown;
      error?: string;
    };
  } catch {
    if (!res.ok) {
      return { cases: runOfflineDemoCounterexamples(graph), mode: "demo" };
    }
    throw new Error(`Invalid JSON response from Counterexample proxy (${res.status})`);
  }

  if (!res.ok) {
    throw new Error(
      data.error || `Counterexample proxy request failed (${res.status})`
    );
  }

  if (data.mode !== "llm") {
    return { cases: runOfflineDemoCounterexamples(graph), mode: "demo" };
  }

  const parsed = CounterexampleResponseSchema.parse({ cases: data.cases });
  return { cases: parsed.cases, mode: "llm" };
}
