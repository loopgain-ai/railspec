import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { type Binding, type IntentGraph } from "../ir/schema";
import {
  compileToAgentMarkdown,
  compileToPytest,
  compileToVitest,
  compileToYaml,
} from "../engine/compiler";
import { GuardrailEngine, type Invariant } from "../runtime/guardrail";
import { type StudioPhase } from "../mcp/useMcpAppBridge";
import { type DocSectionId } from "./docsMeta";
import { type GuideSlug } from "./guidesMeta";
import { TeamsWaitlistModal } from "./TeamsWaitlistModal";
import { useHashScroll } from "../hooks/useHashScroll";
import { version as PACKAGE_VERSION } from "../../package.json";
import phase1Screenshot from "../../docs/screenshots/phase1-typed-nl.png";
import phase3Screenshot from "../../docs/screenshots/phase3-guardrails.png";
import phase4Screenshot from "../../docs/screenshots/phase4-spatial-canvas.png";

const GITHUB_URL = "https://github.com/loopgain-ai/railspec";
const NPM_URL = "https://www.npmjs.com/package/railspec";
const AGENT_SETUP_PROMPT =
  "Read https://railspec.dev/llms.txt and set up RailSpec for this repository.";
// CASL: a request for consent must name who is asking and how to reach them.
// Keep the address working for at least 60 days after each email to the list.
const SENDER_MAILING_ADDRESS =
  "551 Lakeshore Rd E, Suite 285, Mississauga, ON L5G 0A8, Canada";
const SENDER_CONTACT_EMAIL = "hello@railspec.dev";

interface LandingPageProps {
  onOpenStudio: (phase?: StudioPhase) => void;
  onOpenDocs: (section?: DocSectionId) => void;
  onOpenGuides: (slug?: GuideSlug) => void;
}

type DemoSpecId = "trial-expiry-notifier" | "refund-approval";

interface DemoSuggestion {
  label: string;
  type: Binding["type"];
  schema_ref?: string;
  definition: string;
  recommended?: boolean;
}

interface DemoIssue {
  id: string;
  phrase: string;
  start: number;
  end: number;
  reason: string;
  suggestions: DemoSuggestion[];
}

interface DemoSpecConfig {
  id: DemoSpecId;
  label: string;
  raw: string;
  schema: string;
  issues: DemoIssue[];
  initialBoundIds: string[];
  initialSelectedIssueId: string;
  assertions: IntentGraph["assertions"];
  invariants: Invariant[];
}

const DEMO_SPECS: DemoSpecConfig[] = [
  {
    id: "trial-expiry-notifier",
    label: "Trial Expiry Notifier",
    raw: "Notify active users when their trial is almost over.",
    schema: `CREATE TABLE users (
  id UUID PRIMARY KEY,
  status TEXT,
  last_login_at TIMESTAMP,
  trial_ends_at TIMESTAMP
);`,
    issues: [
      {
        id: "bind-1",
        phrase: "Notify",
        start: 0,
        end: 6,
        reason: "Channel, template, and deduplication are unspecified.",
        suggestions: [
          {
            label: "Send transactional email (deduped)",
            type: "action",
            schema_ref: "email.send_template",
            definition:
              "template='trial_ending_v2', dedupe_key=user_id+':trial_48h'",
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
        id: "bind-2",
        phrase: "active users",
        start: 7,
        end: 19,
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
        id: "bind-3",
        phrase: "almost over",
        start: 40,
        end: 51,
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
    ],
    initialBoundIds: ["bind-1"],
    initialSelectedIssueId: "bind-2",
    assertions: [
      {
        id: "edge-01",
        scenario: "User already upgraded to a paid plan",
        binding_id: "bind-2",
        input: {
          status: "active_paid",
          last_login_at: "-2h",
          trial_ends_at: "+24h",
        },
        expected: {
          action: "skip",
          reason: "already_paid",
        },
      },
    ],
    invariants: [
      {
        id: "inv-01",
        rule: "batch_size <= 500",
        tools: ["email.send_template"],
        on_violation: "halt_and_alert",
      },
      {
        id: "inv-02",
        rule: "command !invokes 'git push --force'",
        tools: ["shell"],
        on_violation: "block_call",
      },
    ],
  },
  {
    id: "refund-approval",
    label: "Refund Policy",
    raw: "Flag large refunds immediately for finance review.",
    schema: `interface Payment {
  id: string;
  amount_cents: number;
  currency: 'USD' | 'CAD';
}`,
    issues: [
      {
        id: "ref-1",
        phrase: "large refunds",
        start: 5,
        end: 18,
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
      {
        id: "ref-2",
        phrase: "immediately",
        start: 19,
        end: 30,
        reason: "Unclear whether synchronous or queued SLA.",
        suggestions: [
          {
            label: "Async queue (< 60s SLA)",
            type: "threshold",
            definition: "execution_mode='async', max_delay_seconds=60",
            recommended: true,
          },
          {
            label: "Synchronous (< 2s timeout)",
            type: "threshold",
            definition: "execution_mode='sync', timeout_ms=2000",
          },
        ],
      },
    ],
    initialBoundIds: [],
    initialSelectedIssueId: "ref-1",
    assertions: [
      {
        id: "edge-01",
        scenario: "Refund exceeds $250 USD threshold",
        binding_id: "ref-1",
        input: {
          payment_id: "pay_9f2a",
          amount_cents: 45000,
          currency: "USD",
        },
        expected: {
          action: "require_approval",
          route: "finance-review",
        },
      },
    ],
    invariants: [
      {
        id: "inv-01",
        rule: "amount_cents <= 25000",
        tools: ["payments.refund"],
        on_violation: "require_approval",
      },
    ],
  },
];

function buildInitialDemoBindings(): Record<DemoSpecId, Record<string, Binding>> {
  const result = {} as Record<DemoSpecId, Record<string, Binding>>;
  for (const spec of DEMO_SPECS) {
    const map: Record<string, Binding> = {};
    for (const issue of spec.issues) {
      if (spec.initialBoundIds.includes(issue.id)) {
        const s = issue.suggestions[0];
        map[issue.id] = {
          id: issue.id,
          phrase: issue.phrase,
          start: issue.start,
          end: issue.end,
          type: s.type,
          ...(s.schema_ref ? { schema_ref: s.schema_ref } : {}),
          definition: s.definition,
        };
      }
    }
    result[spec.id] = map;
  }
  return result;
}

const DEMO_INVARIANTS: Invariant[] = [
  {
    id: "inv-01",
    rule: "batch_size <= 500",
    tools: ["email.send_template"],
    on_violation: "halt_and_alert",
  },
  {
    id: "inv-02",
    rule: "command !invokes 'git push --force'",
    tools: ["shell"],
    on_violation: "block_call",
  },
  {
    id: "inv-03",
    rule: "amount_cents <= 25000",
    tools: ["payments.refund"],
    on_violation: "require_approval",
  },
  {
    id: "inv-04",
    rule: "tool != 'db.drop_table'",
    on_violation: "block_call",
  },
];

interface GuardrailPreset {
  id: string;
  label: string;
  note: string;
  tool: string;
  payload: Record<string, unknown>;
}

const GUARDRAIL_PRESETS: GuardrailPreset[] = [
  {
    id: "batch-over",
    label: "Oversized email batch",
    note: "Exceeds batch_size <= 500 limit",
    tool: "email.send_template",
    payload: { template: "trial_ending_v2", batch_size: 650 },
  },
  {
    id: "force-push",
    label: "Force-push shell command",
    note: "Blocked by token-aware !invokes rule",
    tool: "shell",
    payload: { command: "git push --force origin main" },
  },
  {
    id: "grep-safe",
    label: "Read-only grep for same string",
    note: "Allowed — grep is searching text, not invoking git push",
    tool: "shell",
    payload: { command: "grep 'git push --force' README.md" },
  },
  {
    id: "refund-approval",
    label: "High-value refund",
    note: "Above $250 threshold — escalates for human approval",
    tool: "payments.refund",
    payload: { payment_id: "pay_9f2a", amount_cents: 45000, currency: "USD" },
  },
  {
    id: "drop-table",
    label: "Destructive DB call",
    note: "Hard-blocked regardless of prompt instructions",
    tool: "db.drop_table",
    payload: { table: "users" },
  },
];

type OutputFormat = "yaml" | "markdown" | "vitest" | "pytest";

const OUTPUT_TABS: { id: OutputFormat; label: string; filename: string }[] = [
  { id: "yaml", label: "intent.yaml", filename: "trial-expiry-notifier.intent.yaml" },
  { id: "markdown", label: ".spec.md", filename: "trial-expiry-notifier.spec.md" },
  { id: "vitest", label: "Vitest", filename: "trial-expiry-notifier.test.ts" },
  { id: "pytest", label: "pytest", filename: "test_trial_expiry_notifier.py" },
];

const PHASES: {
  step: string;
  phase: StudioPhase;
  title: string;
  irBlock: string;
  accent: string;
  pain: string;
  description: string;
}[] = [
  {
    step: "01",
    phase: "p1",
    title: "Typed NL Linter",
    irBlock: "intent + bindings[]",
    accent: "text-amber-300 border-amber-500/30 bg-amber-500/10",
    pain: "Prompts hide fuzzy words",
    description:
      'Highlight ambiguous phrases like "active users" or "almost over" and bind them to real SQL columns, TypeScript symbols, or API actions.',
  },
  {
    step: "02",
    phase: "p2",
    title: "Counterexample Engine",
    irBlock: "assertions[]",
    accent: "text-sky-300 border-sky-500/30 bg-sky-500/10",
    pain: "Edge cases hit production",
    description:
      "Probe concrete boundary scenarios before writing code, lock expected outcomes, and compile directly into runnable Vitest or pytest suites.",
  },
  {
    step: "03",
    phase: "p3",
    title: "Deterministic Guardrails",
    irBlock: "invariants[]",
    accent: "text-rose-300 border-rose-500/30 bg-rose-500/10",
    pain: "Agents can't self-police",
    description:
      "Enforce hard runtime boundaries in pure TypeScript — no eval, no LLM-in-the-loop — via MCP server, transparent MCP proxy, or PreToolUse hooks.",
  },
  {
    step: "04",
    phase: "p4",
    title: "Spatial Canvas",
    irBlock: "layout.nodes[]",
    accent: "text-violet-300 border-violet-500/30 bg-violet-500/10",
    pain: "Specs become walls of text",
    description:
      "Inspect and rearrange your entire contract graph visually with bidirectional YAML sync and live drift highlights on stale nodes.",
  },
  {
    step: "05",
    phase: "p5",
    title: "Contract Drift Engine",
    irBlock: "railspec drift",
    accent: "text-emerald-300 border-emerald-500/30 bg-emerald-500/10",
    pain: "Specs & code silently diverge",
    description:
      "Catch stale character offsets, renamed schema fields, unparseable invariants, and missing tests in CI or via MCP — with structural auto-fix.",
  },
];

type SetupTabId = "prompt" | "cli" | "antigravity" | "claude" | "codex" | "cursor" | "proxy";

const SETUP_TABS: {
  id: SetupTabId;
  label: string;
  subtitle: string;
  commands: string;
}[] = [
  {
    id: "prompt",
    label: "Agent Prompt",
    subtitle:
      "Paste this one-liner into Antigravity, Claude Code, Claude Desktop, Codex, or Cursor — your agent reads railspec.dev/llms.txt, wires up MCP + hooks for its harness, and initializes intent.yaml automatically.",
    commands: AGENT_SETUP_PROMPT,
  },
  {
    id: "cli",
    label: "CLI & npm",
    subtitle: "Validate, compile tests, check drift, and test guardrails locally or in CI.",
    commands: `# Initialize a new intent.yaml spec in your repo
npx railspec init

# Validate schema, check drift, and reject test-tampering diffs
npx railspec validate --spec ./intent.yaml
npx railspec drift --spec ./intent.yaml
npx railspec diff-gate --spec ./intent.yaml

# Compile runnable Vitest or pytest edge-case suites
npx railspec compile --spec ./intent.yaml --format vitest
npx railspec compile --spec ./intent.yaml --format pytest

# Launch local Studio side-by-side with any terminal CLI
npx railspec studio --spec ./intent.yaml

# Evaluate a tool call deterministically
npx railspec guard --spec ./intent.yaml \\
  --tool email.send_template \\
  --payload '{"batch_size": 650}'`,
  },
  {
    id: "antigravity",
    label: "Antigravity",
    subtitle: "Embedded side-pane Studio (MCP App) + PreToolUse guardrail hook + rules & skill. Zero API key needed.",
    commands: `# Install the RailSpec Antigravity plugin (MCP App UI + PreToolUse hook)
npx railspec setup antigravity --install ~/.gemini/config/plugins/railspec`,
  },
  {
    id: "claude",
    label: "Claude Code & Desktop",
    subtitle: "Per-project .mcp.json, PreToolUse hook, /railspec slash command, or global Claude Desktop MCP setup.",
    commands: `# One-line per-project setup (Claude Code CLI & Claude Desktop Code tab)
npx railspec setup claude --install /path/to/your/repo

# One-line global Claude Desktop app setup (claude_desktop_config.json)
npx railspec setup claude-desktop --install`,
  },
  {
    id: "codex",
    label: "OpenAI Codex",
    subtitle: "Portable Agent Skill, AGENTS.md, MCP server, and native PreToolUse hook. Trust the repo hook once with /hooks.",
    commands: `# One-line per-project Codex MCP config, PreToolUse hook & skill setup
npx railspec setup codex --install /path/to/your/repo`,
  },
  {
    id: "cursor",
    label: "Grok Build/Cursor",
    subtitle: "Installs .cursor/mcp.json, .cursor/hooks.json preToolUse hook, and .cursor/rules/railspec.mdc.",
    commands: `# One-line Grok Build/Cursor MCP + preToolUse hook + rules setup
npx railspec setup cursor --install /path/to/your/repo`,
  },
  {
    id: "proxy",
    label: "MCP Proxy",
    subtitle: "Wrap any existing stdio MCP server to enforce intent.yaml invariants on every upstream tools/call.",
    commands: `# Run RailSpec as a standalone 5-step MCP server
npx railspec mcp --spec ./intent.yaml

# Or wrap ANY upstream MCP server as a transparent guardrail proxy
npx railspec mcp --spec ./intent.yaml -- <upstream-mcp-cmd> [args...]`,
  },
];

type ScreenshotTabId = "p1" | "p3" | "p4";

const SCREENSHOTS: {
  id: ScreenshotTabId;
  label: string;
  caption: string;
  alt: string;
  src: string;
  phase: StudioPhase;
}[] = [
  {
    id: "p1",
    label: "Phase 1 · Typed NL Linter",
    caption:
      "Highlight fuzzy phrases inline, bind them to workspace schemas, and watch intent.yaml compile live.",
    alt: "RailSpec Studio Phase 1 showing the Typed Natural Language Linter with highlighted phrases and live intent.yaml output",
    src: phase1Screenshot,
    phase: "p1",
  },
  {
    id: "p3",
    label: "Phase 3 · Guardrails & Simulator",
    caption:
      "Author deterministic invariants and test arbitrary tool payloads interactively before deploying.",
    alt: "RailSpec Studio Phase 3 showing Deterministic Runtime Guardrails and the interactive Tool-Call Simulator",
    src: phase3Screenshot,
    phase: "p3",
  },
  {
    id: "p4",
    label: "Phase 4 · Spatial Canvas",
    caption:
      "Visualize bindings, edge-case assertions, and guardrails as a bidirectional node graph synced to intent.yaml.",
    alt: "RailSpec Studio Phase 4 showing the Bidirectional Spatial Canvas node graph synced with intent.yaml",
    src: phase4Screenshot,
    phase: "p4",
  },
];

function RailSpecLogo({ className = "w-8 h-8" }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id="rs-lp-bg"
          x1="0"
          y1="0"
          x2="64"
          y2="64"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#1c1c22" />
          <stop offset="100%" stopColor="#09090b" />
        </linearGradient>
        <linearGradient
          id="rs-lp-rail-l"
          x1="16"
          y1="48"
          x2="38"
          y2="15"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#6366f1" />
          <stop offset="100%" stopColor="#a5b4fc" />
        </linearGradient>
        <linearGradient
          id="rs-lp-rail-r"
          x1="29"
          y1="48"
          x2="51"
          y2="15"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#4f46e5" />
          <stop offset="100%" stopColor="#34d399" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill="url(#rs-lp-bg)" />
      <rect
        x="1.5"
        y="1.5"
        width="61"
        height="61"
        rx="13.5"
        stroke="#6366f1"
        strokeOpacity="0.45"
        strokeWidth="1.5"
      />
      <line
        x1="17"
        y1="40"
        x2="30"
        y2="40"
        stroke="#38bdf8"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <line
        x1="22.5"
        y1="29"
        x2="35.5"
        y2="29"
        stroke="#a78bfa"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <line
        x1="31"
        y1="20"
        x2="44"
        y2="20"
        stroke="#fb7185"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path
        d="M16 48C16 32 26 24 38 15"
        stroke="url(#rs-lp-rail-l)"
        strokeWidth="3.75"
        strokeLinecap="round"
      />
      <path
        d="M29 48C29 32 39 24 51 15"
        stroke="url(#rs-lp-rail-r)"
        strokeWidth="3.75"
        strokeLinecap="round"
      />
      <circle cx="16" cy="48" r="2.75" fill="#818cf8" />
      <circle cx="51" cy="15" r="7.5" fill="#34d399" fillOpacity="0.18" />
      <circle cx="51" cy="15" r="4" fill="#34d399" />
    </svg>
  );
}

function GitHubIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
    </svg>
  );
}

function NpmIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M1.763 0C.786 0 0 .786 0 1.763v20.474C0 23.214.786 24 1.763 24h20.474c.977 0 1.763-.786 1.763-1.763V1.763C24 .786 23.214 0 22.237 0zM5.13 5.323l13.837.019-.009 13.836h-3.464l.01-10.382h-3.456L12.04 19.17H5.113z" />
    </svg>
  );
}

function DocsIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
    </svg>
  );
}

function MenuIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <line x1="4" y1="6" x2="20" y2="6" />
      <line x1="4" y1="12" x2="20" y2="12" />
      <line x1="4" y1="18" x2="20" y2="18" />
    </svg>
  );
}

function CloseIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function CopyIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function CheckIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function handleTabListKeyDown<T extends string>(
  event: KeyboardEvent<HTMLDivElement>,
  ids: readonly T[],
  current: T,
  onSelect: (next: T) => void
) {
  const index = ids.indexOf(current);
  if (index === -1) return;

  let nextIndex = -1;
  if (event.key === "ArrowRight") {
    nextIndex = (index + 1) % ids.length;
  } else if (event.key === "ArrowLeft") {
    nextIndex = (index - 1 + ids.length) % ids.length;
  } else if (event.key === "Home") {
    nextIndex = 0;
  } else if (event.key === "End") {
    nextIndex = ids.length - 1;
  }

  if (nextIndex !== -1) {
    event.preventDefault();
    const nextId = ids[nextIndex];
    onSelect(nextId);
    const tabs = event.currentTarget.querySelectorAll<HTMLButtonElement>(
      '[role="tab"]'
    );
    tabs[nextIndex]?.focus();
  }
}

export function LandingPage({
  onOpenStudio,
  onOpenDocs,
  onOpenGuides,
}: LandingPageProps) {
  const [demoSpecId, setDemoSpecId] = useState<DemoSpecId>(
    "trial-expiry-notifier"
  );
  const [bindingsBySpec, setBindingsBySpec] = useState<
    Record<DemoSpecId, Record<string, Binding>>
  >(() => buildInitialDemoBindings());
  const [selectedIssueId, setSelectedIssueId] = useState<string>("bind-2");
  const [customRule, setCustomRule] = useState<string>("");
  const [outputTab, setOutputTab] = useState<OutputFormat>("yaml");
  const [selectedPresetId, setSelectedPresetId] = useState<string>("batch-over");
  const [setupTab, setSetupTab] = useState<SetupTabId>("prompt");
  const [screenshotTab, setScreenshotTab] = useState<ScreenshotTabId>("p1");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<string>("");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [teamsModalOpen, setTeamsModalOpen] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useHashScroll();

  const activeDemo = useMemo(
    () => DEMO_SPECS.find((s) => s.id === demoSpecId) ?? DEMO_SPECS[0],
    [demoSpecId]
  );

  const currentSpecBindings = bindingsBySpec[activeDemo.id] ?? {};

  const selectDemoSpec = useCallback((nextId: DemoSpecId) => {
    setDemoSpecId(nextId);
    const nextSpec = DEMO_SPECS.find((s) => s.id === nextId) ?? DEMO_SPECS[0];
    setSelectedIssueId(nextSpec.initialSelectedIssueId);
    setCustomRule("");
  }, []);

  const applyDemoSuggestion = useCallback(
    (issue: DemoIssue, suggestion: DemoSuggestion) => {
      const binding: Binding = {
        id: issue.id,
        phrase: issue.phrase,
        start: issue.start,
        end: issue.end,
        type: suggestion.type,
        ...(suggestion.schema_ref ? { schema_ref: suggestion.schema_ref } : {}),
        definition: suggestion.definition,
      };
      setBindingsBySpec((prev) => {
        const nextSpecMap = { ...(prev[activeDemo.id] ?? {}), [issue.id]: binding };
        const nextUnbound = activeDemo.issues.find(
          (i) => i.id !== issue.id && !nextSpecMap[i.id]
        );
        if (nextUnbound) {
          setSelectedIssueId(nextUnbound.id);
        }
        return { ...prev, [activeDemo.id]: nextSpecMap };
      });
      setCustomRule("");
    },
    [activeDemo]
  );

  const applyCustomDemoRule = useCallback(
    (issue: DemoIssue) => {
      const trimmed = customRule.trim();
      if (!trimmed) return;
      const fallbackType = issue.suggestions[0]?.type ?? "custom";
      const fallbackRef = issue.suggestions[0]?.schema_ref;
      applyDemoSuggestion(issue, {
        label: "Custom rule",
        type: fallbackType,
        ...(fallbackRef ? { schema_ref: fallbackRef } : {}),
        definition: trimmed,
      });
    },
    [applyDemoSuggestion, customRule]
  );

  const unbindDemoIssue = useCallback(
    (issueId: string) => {
      setBindingsBySpec((prev) => {
        const current = { ...(prev[activeDemo.id] ?? {}) };
        delete current[issueId];
        return { ...prev, [activeDemo.id]: current };
      });
    },
    [activeDemo.id]
  );

  const copyText = useCallback(
    async (key: string, text: string, label: string) => {
      try {
        if (typeof navigator === "undefined" || !navigator.clipboard) {
          throw new Error("Clipboard unavailable");
        }
        await navigator.clipboard.writeText(text);
        setCopiedKey(key);
        setAnnouncement(`${label} copied to clipboard.`);
        if (copyTimerRef.current) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedKey(null);
        }, 2000);
      } catch {
        setAnnouncement(`Unable to copy ${label} automatically.`);
      }
    },
    []
  );

  const activeBindings = useMemo(
    () =>
      activeDemo.issues
        .map((i) => currentSpecBindings[i.id])
        .filter((b): b is Binding => Boolean(b)),
    [activeDemo.issues, currentSpecBindings]
  );

  const demoGraph: IntentGraph = useMemo(
    () => ({
      version: "0.1",
      id: activeDemo.id,
      intent: {
        raw: activeDemo.raw,
        schema_context: activeDemo.schema,
      },
      bindings: activeBindings,
      assertions: activeDemo.assertions,
      invariants: activeDemo.invariants,
    }),
    [activeDemo, activeBindings]
  );

  const compiledOutput = useMemo(() => {
    switch (outputTab) {
      case "yaml":
        return compileToYaml(demoGraph);
      case "markdown":
        return compileToAgentMarkdown(demoGraph);
      case "vitest":
        return compileToVitest(demoGraph);
      case "pytest":
        return compileToPytest(demoGraph);
    }
  }, [demoGraph, outputTab]);

  const guardrailEngine = useMemo(
    () => new GuardrailEngine(DEMO_INVARIANTS),
    []
  );

  const activePreset = useMemo(
    () =>
      GUARDRAIL_PRESETS.find((p) => p.id === selectedPresetId) ??
      GUARDRAIL_PRESETS[0],
    [selectedPresetId]
  );

  const guardrailResult = useMemo(
    () =>
      guardrailEngine.evaluate({
        tool: activePreset.tool,
        payload: activePreset.payload,
      }),
    [guardrailEngine, activePreset]
  );

  const selectedIssue =
    activeDemo.issues.find((i) => i.id === selectedIssueId) ??
    activeDemo.issues[0];
  const selectedBoundValue = currentSpecBindings[selectedIssue.id];

  const activeSetup =
    SETUP_TABS.find((t) => t.id === setupTab) ?? SETUP_TABS[0];

  const activeScreenshot =
    SCREENSHOTS.find((s) => s.id === screenshotTab) ?? SCREENSHOTS[0];

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 selection:bg-indigo-500/30 selection:text-indigo-100">
      {/* Centralized polite screen-reader announcer */}
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      {/* Skip link */}
      <a
        href="#main-content"
        className="visually-hidden focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-lg focus:bg-indigo-600 focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white focus:shadow-lg"
      >
        Skip to main content
      </a>

      {/* Sticky Top Header */}
      <header className="sticky top-0 z-40 border-b border-zinc-800/80 bg-zinc-950/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 sm:gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
          <a
            href="#top"
            className="flex shrink-0 items-center gap-2.5 text-zinc-100 hover:text-white transition"
          >
            <RailSpecLogo className="w-8 h-8 shrink-0" />
            <span className="text-base font-semibold tracking-tight">
              RailSpec
            </span>
            <span className="hidden sm:inline-flex items-center rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[11px] text-indigo-300">
              v{PACKAGE_VERSION}
            </span>
          </a>

          <nav aria-label="Primary" className="hidden lg:block">
            <ul className="flex items-center gap-5 xl:gap-6 text-sm text-zinc-400">
              <li>
                <a href="#how-it-works" className="whitespace-nowrap hover:text-zinc-100 transition">
                  Architecture
                </a>
              </li>
              <li>
                <a href="#guardrails" className="whitespace-nowrap hover:text-zinc-100 transition">
                  Guardrails
                </a>
              </li>
              <li>
                <a href="#studio-preview" className="whitespace-nowrap hover:text-zinc-100 transition">
                  Studio
                </a>
              </li>
              <li>
                <a href="#quick-start" className="whitespace-nowrap hover:text-zinc-100 transition">
                  Quick Start
                </a>
              </li>
              <li>
                <a href="#pricing" className="whitespace-nowrap hover:text-zinc-100 transition">
                  Pricing
                </a>
              </li>
            </ul>
          </nav>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
            <a
              href="/guides"
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                  e.preventDefault();
                  setMobileMenuOpen(false);
                  onOpenGuides(undefined);
                }
              }}
              className="hidden sm:inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-900/70 px-2.5 sm:px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
            >
              <span>Guides</span>
            </a>
            <a
              href="/docs"
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                  e.preventDefault();
                  setMobileMenuOpen(false);
                  onOpenDocs("overview");
                }
              }}
              className="inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-900/70 px-2.5 sm:px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
            >
              <DocsIcon className="w-3.5 h-3.5 text-indigo-400" />
              <span>Docs</span>
            </a>
            <a
              href={NPM_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden xl:inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
            >
              <NpmIcon className="w-3.5 h-3.5 text-rose-400" />
              <span>npm</span>
            </a>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden md:inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
            >
              <GitHubIcon className="w-3.5 h-3.5" />
              <span>GitHub</span>
            </a>
            <a
              href="#updates"
              className="hidden sm:inline-flex lg:hidden xl:inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
            >
              <span>Get updates</span>
            </a>
            <a
              href="/studio"
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                  e.preventDefault();
                  setMobileMenuOpen(false);
                  onOpenStudio();
                }
              }}
              className="inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-lg bg-indigo-600 px-2.5 sm:px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm shadow-indigo-950/60 hover:bg-indigo-500 transition"
            >
              <span className="sm:hidden">Studio</span>
              <span className="hidden sm:inline">Launch Studio</span>
              <span aria-hidden="true">→</span>
            </a>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((open) => !open)}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-nav-menu"
              aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
              className="inline-flex lg:hidden min-h-9 min-w-9 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:border-zinc-700 hover:text-white transition cursor-pointer"
            >
              {mobileMenuOpen ? (
                <CloseIcon className="w-4 h-4" />
              ) : (
                <MenuIcon className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>

        {/* Mobile Navigation Drawer */}
        {mobileMenuOpen && (
          <div
            id="mobile-nav-menu"
            className="border-t border-zinc-800/80 bg-zinc-950/95 px-4 py-4 sm:px-6 lg:hidden"
          >
            <nav aria-label="Mobile navigation" className="space-y-1">
              {[
                { href: "#how-it-works", label: "Architecture" },
                { href: "#guardrails", label: "Guardrails" },
                { href: "#studio-preview", label: "Studio" },
                { href: "#quick-start", label: "Quick Start" },
                { href: "#pricing", label: "Pricing" },
              ].map((item) => (
                <a
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="block rounded-lg px-3 py-2 text-sm font-medium text-zinc-300 hover:bg-zinc-900 hover:text-white transition"
                >
                  {item.label}
                </a>
              ))}
              <a
                href="/guides"
                onClick={(e) => {
                  if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                    e.preventDefault();
                    setMobileMenuOpen(false);
                    onOpenGuides(undefined);
                  }
                }}
                className="block rounded-lg px-3 py-2 text-sm font-medium text-zinc-300 hover:bg-zinc-900 hover:text-white transition"
              >
                Guides
              </a>
            </nav>
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-zinc-800/80 pt-3">
              <a
                href={NPM_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
              >
                <NpmIcon className="w-3.5 h-3.5 text-rose-400" />
                <span>npm</span>
              </a>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
              >
                <GitHubIcon className="w-3.5 h-3.5" />
                <span>GitHub</span>
              </a>
              <a
                href="#updates"
                onClick={() => setMobileMenuOpen(false)}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
              >
                <span>Get updates</span>
              </a>
            </div>
          </div>
        )}
      </header>

      <main id="top">
        {/* Hero Section */}
        <section className="relative overflow-hidden border-b border-zinc-800/70">
          {/* Atmospheric background */}
          <div
            className="pointer-events-none absolute inset-0 rs-grid-bg opacity-60"
            aria-hidden="true"
          />
          <div
            className="pointer-events-none absolute inset-x-0 -top-40 h-[480px] bg-[radial-gradient(ellipse_70%_55%_at_50%_0%,rgba(99,102,241,0.22),rgba(16,185,129,0.06)_55%,transparent_80%)]"
            aria-hidden="true"
          />

          <div className="relative mx-auto max-w-7xl px-4 pt-16 pb-20 sm:px-6 sm:pt-24 sm:pb-24 lg:px-8">
            <div className="mx-auto max-w-3xl text-center">
              <div className="mb-6 inline-flex flex-wrap items-center justify-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1 text-xs font-medium text-emerald-300">
                <span
                  className="rs-live-dot h-2 w-2 rounded-full bg-emerald-400"
                  aria-hidden="true"
                />
                <span>Open Source · Apache-2.0 · Live on GitHub &amp; npm</span>
              </div>

              <h1
                id="main-content"
                tabIndex={-1}
                className="text-4xl font-bold tracking-tight text-white sm:text-6xl sm:leading-[1.08] outline-none"
              >
                English is too ambiguous. Code is too brittle.{" "}
                <span className="bg-gradient-to-r from-indigo-400 via-sky-300 to-emerald-300 bg-clip-text text-transparent">
                  Make intent executable.
                </span>
              </h1>

              <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-zinc-400 sm:text-lg">
                Turn plain English into tests, guardrails and drift checks your
                coding agent can&apos;t skip, for one feature or a whole repo.{" "}
                Describe a feature in plain English, and your coding agent maps the fuzzy words to your real schema and works out the edge cases with you in one diffable{" "}
                <code className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-sm text-indigo-300 border border-zinc-800">
                  intent.yaml
                </code>
                . RailSpec compiles it into Vitest or pytest tests, blocks rule-breaking tool calls and test tampering before they run, and flags drift between spec and code in CI.
              </p>

              {/* Primary CTAs */}
              <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => onOpenStudio()}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-indigo-600 px-6 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-950/70 hover:bg-indigo-500 transition cursor-pointer"
                >
                  <span>Try Interactive Studio</span>
                  <span aria-hidden="true">→</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    copyText(
                      "hero-agent-prompt",
                      AGENT_SETUP_PROMPT,
                      "Agent setup prompt"
                    )
                  }
                  title={`Copies: "${AGENT_SETUP_PROMPT}"`}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-emerald-500/45 bg-emerald-500/12 px-5 py-2.5 text-sm font-semibold text-emerald-200 hover:border-emerald-400 hover:bg-emerald-500/20 hover:text-white transition cursor-pointer"
                >
                  {copiedKey === "hero-agent-prompt" ? (
                    <>
                      <CheckIcon className="w-4 h-4 text-emerald-400" />
                      <span>Prompt copied — paste in your agent</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon className="w-4 h-4 text-emerald-400" />
                      <span>Set up your agent with a prompt</span>
                    </>
                  )}
                </button>

                <a
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900/90 px-5 py-2.5 text-sm font-medium text-zinc-200 hover:border-zinc-600 hover:bg-zinc-800/80 hover:text-white transition"
                >
                  <GitHubIcon className="w-4 h-4" />
                  <span>Star on GitHub</span>
                </a>

                <a
                  href={NPM_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/60 px-5 py-2.5 text-sm font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
                >
                  <NpmIcon className="w-4 h-4 text-rose-400" />
                  <span>railspec on npm</span>
                </a>
              </div>

              {/* Quick-copy npx command bar */}
              <div className="mx-auto mt-6 flex max-w-md items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-900/90 px-4 py-2.5 font-mono text-xs sm:text-sm text-zinc-300 shadow-inner">
                <div className="flex items-center gap-2 overflow-x-auto">
                  <span className="select-none text-emerald-400" aria-hidden="true">
                    $
                  </span>
                  <code className="whitespace-nowrap">npx railspec init</code>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    copyText("hero-npx", "npx railspec init", "Install command")
                  }
                  aria-label="Copy npx railspec init command"
                  className="inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-800/80 px-2.5 py-1 text-xs font-sans font-medium text-zinc-200 hover:bg-zinc-700 transition cursor-pointer"
                >
                  {copiedKey === "hero-npx" ? (
                    <>
                      <CheckIcon className="w-3.5 h-3.5 text-emerald-400" />
                      <span className="text-emerald-300">Copied</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon className="w-3.5 h-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Live Interactive Hero Workbench: Typed NL -> Compiled Artifacts */}
            <div className="mt-14 rounded-2xl border border-zinc-800 bg-zinc-900/75 shadow-2xl shadow-black/60 backdrop-blur-sm overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 bg-zinc-900/95 px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80" aria-hidden="true" />
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" aria-hidden="true" />
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" aria-hidden="true" />
                  <span className="ml-1 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-indigo-300">
                    Interactive Demo
                  </span>
                  <div
                    role="group"
                    aria-label="Example specs"
                    className="inline-flex items-center rounded-lg border border-zinc-800 bg-zinc-950 p-0.5"
                  >
                    {DEMO_SPECS.map((spec) => {
                      const active = spec.id === activeDemo.id;
                      return (
                        <button
                          key={spec.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => selectDemoSpec(spec.id)}
                          className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                            active
                              ? "bg-zinc-800 text-white"
                              : "text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          {spec.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <span
                  className={`font-mono text-[11px] ${
                    activeBindings.length === activeDemo.issues.length
                      ? "text-emerald-400"
                      : "text-amber-300"
                  }`}
                >
                  {activeBindings.length}/{activeDemo.issues.length} phrases bound
                </span>
              </div>

              <div className="grid lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-zinc-800">
                {/* Left: Interactive Typed NL Sentence & Studio-style Resolution Card */}
                <div className="min-w-0 p-5 sm:p-6 flex flex-col justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                      <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                        Phase 1 · Plain-English Intent (Example)
                      </span>
                      <span className="text-xs text-zinc-500">
                        Click a phrase to resolve
                      </span>
                    </div>

                    <div className="rounded-xl border border-zinc-800 bg-zinc-950/90 p-4 sm:p-5 text-lg sm:text-xl leading-relaxed text-zinc-100">
                      <p>
                        {(() => {
                          const nodes: ReactNode[] = [];
                          let cursor = 0;
                          for (const issue of activeDemo.issues) {
                            if (issue.start > cursor) {
                              nodes.push(
                                <span key={`txt-${cursor}`}>
                                  {activeDemo.raw.slice(cursor, issue.start)}
                                </span>
                              );
                            }
                            const isBound = Boolean(currentSpecBindings[issue.id]);
                            const isSelected = selectedIssue.id === issue.id;
                            nodes.push(
                              <button
                                key={issue.id}
                                type="button"
                                onClick={() => {
                                  setSelectedIssueId(issue.id);
                                  setCustomRule("");
                                }}
                                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-left transition cursor-pointer ${
                                  isBound
                                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:border-emerald-400"
                                    : "underline decoration-wavy decoration-amber-400 underline-offset-4 text-amber-200 hover:bg-amber-400/15"
                                } ${isSelected ? "ring-2 ring-indigo-400/70" : ""}`}
                              >
                                {isBound && (
                                  <span className="text-xs" aria-hidden="true">
                                    ✓
                                  </span>
                                )}
                                <span>{issue.phrase}</span>
                              </button>
                            );
                            cursor = issue.end;
                          }
                          if (cursor < activeDemo.raw.length) {
                            nodes.push(
                              <span key="txt-end">
                                {activeDemo.raw.slice(cursor)}
                              </span>
                            );
                          }
                          return nodes;
                        })()}
                      </p>
                    </div>

                    {/* Studio-style Resolution Card */}
                    <div className="mt-4 rounded-xl border border-amber-500/30 bg-zinc-950/85 p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold text-amber-300">
                            Resolve &ldquo;{selectedIssue.phrase}&rdquo;
                          </div>
                          <p className="mt-0.5 text-xs text-zinc-400">
                            {selectedIssue.reason}
                          </p>
                        </div>
                        {selectedBoundValue && (
                          <button
                            type="button"
                            onClick={() => unbindDemoIssue(selectedIssue.id)}
                            className="shrink-0 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-400 hover:border-zinc-500 hover:text-zinc-200 transition cursor-pointer"
                          >
                            Unbind
                          </button>
                        )}
                      </div>

                      <div className="space-y-2">
                        {selectedIssue.suggestions.map((suggestion) => {
                          const isChosen =
                            selectedBoundValue?.definition ===
                            suggestion.definition;
                          return (
                            <button
                              key={suggestion.label}
                              type="button"
                              onClick={() =>
                                applyDemoSuggestion(selectedIssue, suggestion)
                              }
                              className={`w-full text-left rounded-lg border px-3 py-2.5 transition cursor-pointer ${
                                isChosen
                                  ? "border-emerald-500/60 bg-emerald-500/15"
                                  : suggestion.recommended
                                    ? "border-emerald-500/25 bg-zinc-900/70 hover:border-emerald-500/50 hover:bg-emerald-500/10"
                                    : "border-zinc-800 bg-zinc-900/50 hover:border-zinc-700 hover:bg-zinc-900"
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-xs font-medium text-zinc-100">
                                    {suggestion.label}
                                  </span>
                                  {suggestion.recommended && (
                                    <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                                      Recommended
                                    </span>
                                  )}
                                  {isChosen && (
                                    <span className="font-mono text-[10px] text-emerald-300">
                                      ✓ Bound
                                    </span>
                                  )}
                                </div>
                                <span className="font-mono text-[11px] text-indigo-300">
                                  {suggestion.type}
                                </span>
                              </div>
                              <div className="mt-1 font-mono text-[11px] text-zinc-400 break-all">
                                {suggestion.definition}
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      {/* Custom exact rule input */}
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          applyCustomDemoRule(selectedIssue);
                        }}
                        className="flex items-center gap-2 pt-0.5"
                      >
                        <input
                          type="text"
                          value={customRule}
                          onChange={(e) => setCustomRule(e.target.value)}
                          placeholder="Custom exact rule..."
                          aria-label={`Custom exact rule for ${selectedIssue.phrase}`}
                          className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-900/80 px-3 py-1.5 font-mono text-xs text-zinc-200 placeholder:text-zinc-500 focus:border-indigo-500/60 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={!customRule.trim()}
                          className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
                        >
                          Bind
                        </button>
                      </form>
                    </div>
                  </div>

                  {/* Mini schema context footer */}
                  <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/50 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                      <span className="font-mono text-[11px] text-zinc-500">
                        Schema Context (Demo Example)
                      </span>
                      <button
                        type="button"
                        onClick={() => onOpenStudio("p1")}
                        className="font-mono text-[11px] text-indigo-300 hover:text-indigo-200 transition cursor-pointer"
                      >
                        Try your own spec in Studio →
                      </button>
                    </div>
                    <pre className="font-mono text-xs text-zinc-400 overflow-x-auto leading-relaxed">
                      <code>{activeDemo.schema}</code>
                    </pre>
                  </div>
                </div>

                {/* Right: Live Compiled Output Tabs */}
                <div className="min-w-0 flex flex-col bg-zinc-950/80">
                  <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-4">
                    <div
                      role="tablist"
                      aria-label="Compiled output formats"
                      onKeyDown={(e) =>
                        handleTabListKeyDown(
                          e,
                          OUTPUT_TABS.map((t) => t.id),
                          outputTab,
                          setOutputTab
                        )
                      }
                      className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
                    >
                      {OUTPUT_TABS.map((tab) => {
                        const selected = outputTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            id={`hero-tab-${tab.id}`}
                            aria-selected={selected}
                            tabIndex={selected ? 0 : -1}
                            onClick={() => setOutputTab(tab.id)}
                            className={`rs-tab shrink-0 px-3 py-3 font-mono text-xs transition cursor-pointer ${
                              selected
                                ? "text-indigo-300"
                                : "text-zinc-400 hover:text-zinc-200"
                            }`}
                          >
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        copyText(
                          `hero-output-${outputTab}`,
                          compiledOutput,
                          `Compiled ${outputTab}`
                        )
                      }
                      aria-label={`Copy compiled ${outputTab} output`}
                      className="inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-white transition cursor-pointer"
                    >
                      {copiedKey === `hero-output-${outputTab}` ? (
                        <>
                          <CheckIcon className="w-3.5 h-3.5 text-emerald-400" />
                          <span className="text-emerald-300">Copied</span>
                        </>
                      ) : (
                        <>
                          <CopyIcon className="w-3.5 h-3.5" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>

                  <div
                    role="tabpanel"
                    aria-labelledby={`hero-tab-${outputTab}`}
                    className="flex-1 overflow-auto p-4 sm:p-5 max-h-[500px]"
                  >
                    <pre className="font-mono text-xs leading-relaxed text-zinc-300 whitespace-pre">
                      <code>{compiledOutput}</code>
                    </pre>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Agent Ecosystem Strip */}
        <section className="border-b border-zinc-800/70 bg-zinc-900/30 py-10">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <p className="text-center font-mono text-xs uppercase tracking-widest text-zinc-400">
              Works natively inside your AI coding agent — Zero external API key required
            </p>
            <ul className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {[
                {
                  name: "Antigravity",
                  detail: "Embedded Side-Pane Studio + PreToolUse",
                },
                {
                  name: "Claude Code & Desktop",
                  detail: ".mcp.json + /railspec + PreToolUse",
                },
                {
                  name: "OpenAI Codex",
                  detail: "Skill + MCP + PreToolUse",
                },
                {
                  name: "Grok Build/Cursor",
                  detail: ".cursor/mcp.json + PreToolUse",
                },
                {
                  name: "Any MCP Server",
                  detail: "Transparent Guardrail Proxy",
                },
              ].map((agent) => (
                <li
                  key={agent.name}
                  className="rounded-xl border border-zinc-800/80 bg-zinc-950/70 px-4 py-3 text-center"
                >
                  <div className="text-sm font-semibold text-zinc-100">
                    {agent.name}
                  </div>
                  <div className="mt-1 text-xs text-zinc-400">
                    {agent.detail}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* 5-Phase Architecture Section */}
        <section id="how-it-works" className="py-20 sm:py-24 border-b border-zinc-800/70">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl">
              <span className="font-mono text-xs uppercase tracking-wider text-indigo-400">
                One Shared IR · intent.yaml v0.1
              </span>
              <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
                Five composable phases. Zero lock-in.
              </h2>
              <p className="mt-4 text-base text-zinc-400 leading-relaxed">
                Each RailSpec phase runs standalone via CLI, MCP server, or PreToolUse hook — or together inside the unified Studio. Every layer reads and writes one diffable, Zod-validated{" "}
                <code className="font-mono text-sm text-indigo-300">intent.yaml</code>.
              </p>
            </div>

            <ol className="mt-12 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
              {PHASES.map((item) => (
                <li
                  key={item.step}
                  className="group flex flex-col justify-between rounded-2xl border border-zinc-800 bg-zinc-900/50 p-6 hover:border-zinc-700 transition"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-zinc-500">
                        PHASE {item.step}
                      </span>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] ${item.accent}`}
                      >
                        {item.irBlock}
                      </span>
                    </div>
                    <h3 className="mt-4 text-lg font-semibold text-white">
                      {item.title}
                    </h3>
                    <p className="mt-1 text-xs font-medium text-zinc-500">
                      Solves: {item.pain}
                    </p>
                    <p className="mt-3 text-sm leading-relaxed text-zinc-400">
                      {item.description}
                    </p>
                  </div>

                  <div className="mt-6 pt-4 border-t border-zinc-800/80">
                    <button
                      type="button"
                      onClick={() => onOpenStudio(item.phase)}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-300 hover:text-indigo-200 transition cursor-pointer"
                    >
                      <span>Open Phase {item.step} in Studio</span>
                      <span aria-hidden="true">→</span>
                    </button>
                  </div>
                </li>
              ))}

              {/* 6th card: Two Workflows */}
              <li className="flex flex-col justify-between rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-indigo-950/40 via-zinc-900/70 to-emerald-950/20 p-6">
                <div>
                  <span className="font-mono text-xs font-semibold text-emerald-300">
                    TWO WORKFLOWS
                  </span>
                  <h3 className="mt-4 text-lg font-semibold text-white">
                    Repo-wide guardrails or per-feature specs
                  </h3>
                  <ul className="mt-3 space-y-2.5 text-sm text-zinc-300">
                    <li className="flex items-start gap-2">
                      <span className="text-emerald-400 font-mono" aria-hidden="true">
                        •
                      </span>
                      <span>
                        <strong className="text-white">Root intent.yaml:</strong>{" "}
                        Enforce ongoing safety rails (no force-push, no table drops, batch caps) on every agent session.
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-indigo-400 font-mono" aria-hidden="true">
                        •
                      </span>
                      <span>
                        <strong className="text-white">specs/&lt;feature&gt;.intent.yaml:</strong>{" "}
                        Lock edge cases and compile tests before implementing a new feature.
                      </span>
                    </li>
                  </ul>
                </div>

                <div className="mt-6 pt-4 border-t border-indigo-500/20">
                  <button
                    type="button"
                    onClick={() => onOpenStudio()}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-300 hover:text-emerald-200 transition cursor-pointer"
                  >
                    <span>Explore built-in templates</span>
                    <span aria-hidden="true">→</span>
                  </button>
                </div>
              </li>
            </ol>
          </div>
        </section>

        {/* Live Interactive Deterministic Guardrail Simulator */}
        <section id="guardrails" className="py-20 sm:py-24 border-b border-zinc-800/70 bg-zinc-900/20">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="grid gap-10 lg:grid-cols-12 lg:items-start">
              <div className="lg:col-span-5">
                <span className="font-mono text-xs uppercase tracking-wider text-rose-400">
                  Pure TypeScript Runtime · No eval · No LLM-in-the-loop
                </span>
                <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
                  Deterministic guardrails with no LLM in the loop
                </h2>
                <p className="mt-4 text-base text-zinc-400 leading-relaxed">
                  Prompt instructions like{" "}
                  <em className="text-zinc-300">&ldquo;please don&apos;t force-push&rdquo;</em>{" "}
                  are suggestions. RailSpec enforces{" "}
                  <code className="font-mono text-sm text-rose-300">invariants[]</code>{" "}
                  synchronously before any tool call executes — including token-aware shell parsing (
                  <code className="font-mono text-xs text-zinc-200">!invokes</code>) that blocks{" "}
                  <code className="font-mono text-xs text-rose-300">git push --force</code>{" "}
                  while avoiding false matches on{" "}
                  <code className="font-mono text-xs text-emerald-300">grep</code> or commit messages.
                </p>

                {/* Active Invariants List */}
                <div className="mt-6 rounded-xl border border-zinc-800 bg-zinc-950/90 p-4">
                  <div className="font-mono text-[11px] uppercase tracking-wider text-zinc-500 mb-3">
                    Active Invariants Loaded in Live Engine
                  </div>
                  <ul className="space-y-2 font-mono text-xs">
                    {DEMO_INVARIANTS.map((inv) => {
                      const isViolated =
                        guardrailResult.violatedInvariant?.id === inv.id;
                      return (
                        <li
                          key={inv.id}
                          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 transition ${
                            isViolated
                              ? "border-rose-500/60 bg-rose-500/15 text-rose-200"
                              : "border-zinc-800 bg-zinc-900/60 text-zinc-300"
                          }`}
                        >
                          <span>{inv.rule}</span>
                          <span className="text-[10px] uppercase tracking-wider text-zinc-400">
                            {inv.on_violation}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>

              {/* Right: Live Simulator Panel */}
              <div className="lg:col-span-7 rounded-2xl border border-zinc-800 bg-zinc-950/90 p-5 sm:p-6 shadow-xl">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-zinc-800">
                  <div>
                    <h3 className="text-sm font-semibold text-white">
                      Interactive GuardrailEngine Simulator
                    </h3>
                    <p className="text-xs text-zinc-400">
                      Runs RailSpec&apos;s real TypeScript runtime directly in your browser.
                    </p>
                  </div>
                  <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] text-emerald-300">
                    &lt; 1ms deterministic
                  </span>
                </div>

                {/* Preset Buttons */}
                <div className="mt-4">
                  <div className="font-mono text-[11px] uppercase tracking-wider text-zinc-500 mb-2.5">
                    Select a simulated agent tool call
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {GUARDRAIL_PRESETS.map((preset) => {
                      const active = preset.id === activePreset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setSelectedPresetId(preset.id)}
                          className={`rounded-xl border px-3.5 py-2.5 text-left transition cursor-pointer ${
                            active
                              ? "border-indigo-500/70 bg-indigo-500/15 text-white"
                              : "border-zinc-800 bg-zinc-900/50 text-zinc-300 hover:border-zinc-700"
                          }`}
                        >
                          <div className="text-xs font-semibold">
                            {preset.label}
                          </div>
                          <div className="mt-0.5 text-[11px] text-zinc-400">
                            {preset.note}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Payload Preview */}
                <div className="mt-5 rounded-xl border border-zinc-800 bg-zinc-900/70 p-4">
                  <div className="flex items-center justify-between font-mono text-[11px] text-zinc-400 mb-2">
                    <span>Tool: <strong className="text-sky-300">{activePreset.tool}</strong></span>
                    <span>PreToolUse / MCP tools/call</span>
                  </div>
                  <pre className="font-mono text-xs text-zinc-200 overflow-x-auto">
                    <code>{JSON.stringify(activePreset.payload, null, 2)}</code>
                  </pre>
                </div>

                {/* Live Decision Result */}
                <div
                  className={`mt-4 rounded-xl border p-4 ${
                    guardrailResult.allowed
                      ? "border-emerald-500/40 bg-emerald-500/10"
                      : guardrailResult.action === "require_approval"
                        ? "border-amber-500/40 bg-amber-500/10"
                        : "border-rose-500/40 bg-rose-500/10"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`font-mono text-xs font-bold uppercase tracking-wider ${
                        guardrailResult.allowed
                          ? "text-emerald-300"
                          : guardrailResult.action === "require_approval"
                            ? "text-amber-300"
                            : "text-rose-300"
                      }`}
                    >
                      Decision: {guardrailResult.action.replace(/_/g, " ")}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-300">
                      allowed: {String(guardrailResult.allowed)}
                    </span>
                  </div>
                  <p className="mt-1.5 font-mono text-xs text-zinc-200">
                    {guardrailResult.reason}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Real Studio Screenshots Showcase */}
        <section id="studio-preview" className="py-20 sm:py-24 border-b border-zinc-800/70">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="max-w-2xl">
                <span className="font-mono text-xs uppercase tracking-wider text-indigo-400">
                  Web Studio &amp; Embedded MCP App
                </span>
                <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
                  See the unified Studio in action
                </h2>
                <p className="mt-3 text-base text-zinc-400">
                  Run it in the browser with Offline Demo Mode, or open it directly in your coding agent&apos;s side pane via MCP Apps.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onOpenStudio(activeScreenshot.phase)}
                className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-indigo-500/40 bg-indigo-500/15 px-4 py-2 text-sm font-medium text-indigo-200 hover:bg-indigo-500/25 transition cursor-pointer"
              >
                <span>Open live in Studio</span>
                <span aria-hidden="true">→</span>
              </button>
            </div>

            <div className="mt-8">
              <div
                role="tablist"
                aria-label="RailSpec Studio screenshots"
                onKeyDown={(e) =>
                  handleTabListKeyDown(
                    e,
                    SCREENSHOTS.map((s) => s.id),
                    screenshotTab,
                    setScreenshotTab
                  )
                }
                className="flex items-center gap-2 overflow-x-auto border-b border-zinc-800"
              >
                {SCREENSHOTS.map((shot) => {
                  const selected = shot.id === screenshotTab;
                  return (
                    <button
                      key={shot.id}
                      type="button"
                      role="tab"
                      id={`shot-tab-${shot.id}`}
                      aria-selected={selected}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => setScreenshotTab(shot.id)}
                      className={`rs-tab shrink-0 px-4 py-3 text-xs sm:text-sm font-medium transition cursor-pointer ${
                        selected
                          ? "text-indigo-300"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      {shot.label}
                    </button>
                  );
                })}
              </div>

              <div
                role="tabpanel"
                aria-labelledby={`shot-tab-${activeScreenshot.id}`}
                className="mt-6"
              >
                <figure className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/60 shadow-2xl">
                  <img
                    src={activeScreenshot.src}
                    alt={activeScreenshot.alt}
                    loading="lazy"
                    className="w-full h-auto block"
                  />
                  <figcaption className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800 bg-zinc-950/90 px-5 py-3.5 text-xs sm:text-sm text-zinc-400">
                    <span>{activeScreenshot.caption}</span>
                    <button
                      type="button"
                      onClick={() => onOpenStudio(activeScreenshot.phase)}
                      className="font-mono text-xs text-indigo-300 hover:text-indigo-200 transition cursor-pointer"
                    >
                      Try this phase →
                    </button>
                  </figcaption>
                </figure>
              </div>
            </div>
          </div>
        </section>

        {/* Quick Start & Integrations Section */}
        <section id="quick-start" className="py-20 sm:py-24 border-b border-zinc-800/70 bg-zinc-900/20">
          <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-2xl mx-auto">
              <span className="font-mono text-xs uppercase tracking-wider text-emerald-400">
                Get Started in 60 Seconds
              </span>
              <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
                Install from npm. Wire into any agent.
              </h2>
              <p className="mt-3 text-base text-zinc-400">
                Requires Node.js &ge; 20. Published on npm as{" "}
                <a
                  href={NPM_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-indigo-300 underline decoration-indigo-500/40 underline-offset-4 hover:text-indigo-200"
                >
                  railspec
                </a>{" "}
                with CLI (<code className="font-mono text-zinc-200">railspec</code>) and MCP server (<code className="font-mono text-zinc-200">railspec-mcp</code>) binaries included.
              </p>
            </div>

            <div className="mt-10 rounded-2xl border border-zinc-800 bg-zinc-950 overflow-hidden shadow-xl">
              <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3 sm:px-4">
                <div
                  role="tablist"
                  aria-label="Quick start setup guides"
                  onKeyDown={(e) =>
                    handleTabListKeyDown(
                      e,
                      SETUP_TABS.map((t) => t.id),
                      setupTab,
                      setSetupTab
                    )
                  }
                  className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
                >
                  {SETUP_TABS.map((tab) => {
                    const selected = tab.id === setupTab;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        id={`setup-tab-${tab.id}`}
                        aria-selected={selected}
                        tabIndex={selected ? 0 : -1}
                        onClick={() => setSetupTab(tab.id)}
                        className={`rs-tab shrink-0 px-3 py-3 text-xs sm:text-sm font-medium transition cursor-pointer ${
                          selected
                            ? "text-indigo-300"
                            : "text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    copyText(
                      `setup-${activeSetup.id}`,
                      activeSetup.commands,
                      `${activeSetup.label} commands`
                    )
                  }
                  aria-label={`Copy ${activeSetup.label} setup commands`}
                  className="inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-white transition cursor-pointer"
                >
                  {copiedKey === `setup-${activeSetup.id}` ? (
                    <>
                      <CheckIcon className="w-3.5 h-3.5 text-emerald-400" />
                      <span className="text-emerald-300">Copied</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon className="w-3.5 h-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>

              <div
                role="tabpanel"
                aria-labelledby={`setup-tab-${activeSetup.id}`}
                className="p-5 sm:p-6"
              >
                <p className="text-sm text-zinc-400 mb-4">
                  {activeSetup.subtitle}
                </p>
                <pre className="rounded-xl border border-zinc-800/80 bg-zinc-900/70 p-4 font-mono text-xs sm:text-sm leading-relaxed text-zinc-200 overflow-x-auto">
                  <code>{activeSetup.commands}</code>
                </pre>
              </div>
            </div>
          </div>
        </section>

        {/* Plans & Teams Section */}
        <section id="pricing" className="py-20 sm:py-24 border-b border-zinc-800/70">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl">
              <span className="font-mono text-xs uppercase tracking-wider text-indigo-400">
                Open Core &amp; Teams
              </span>
              <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
                Free for individual devs. Built to scale across teams.
              </h2>
              <p className="mt-3 text-base text-zinc-400">
                The entire local execution loop—CLI, MCP server, PreToolUse hooks, offline{" "}
                <code className="font-mono text-zinc-200">extends</code>, and Studio—stays free
                forever under Apache 2.0. Upgrade to Teams for multi-repo governance.
              </p>
            </div>

            <div className="mt-10 grid gap-6 lg:grid-cols-2">
              {/* OSS Free */}
              <div className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-6 sm:p-8 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xl font-semibold text-white">Open Source</h3>
                    <span className="rounded-full border border-zinc-700 bg-zinc-900 px-2.5 py-0.5 font-mono text-xs text-zinc-300">
                      Apache 2.0
                    </span>
                  </div>
                  <div className="mt-4 flex items-baseline gap-1">
                    <span className="text-4xl font-bold text-white">$0</span>
                    <span className="text-sm text-zinc-400">forever</span>
                  </div>
                  <p className="mt-3 text-sm text-zinc-400">
                    Everything you need to spec, test, and guard AI coding agents inside a
                    repository.
                  </p>
                  <ul className="mt-6 space-y-2.5 text-sm text-zinc-300">
                    {[
                      "Full CLI, MCP server/proxy & PreToolUse hooks (100% local)",
                      "Local relative-path extends for monorepos",
                      "Contract regression diff (railspec drift --base main)",
                      "Client-side secret redaction & local audit log (railspec audit tail)",
                      "Offline Ed25519 waiver verification & Studio Review Mode",
                    ].map((item) => (
                      <li key={item} className="flex items-start gap-2.5">
                        <CheckIcon className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="mt-8">
                  <button
                    type="button"
                    onClick={() => onOpenStudio()}
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-sm font-semibold text-white hover:border-zinc-500 transition cursor-pointer"
                  >
                    Open Interactive Studio
                  </button>
                </div>
              </div>

              {/* Teams */}
              <div className="rounded-2xl border border-indigo-500/40 bg-indigo-950/20 p-6 sm:p-8 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xl font-semibold text-white">RailSpec Teams</h3>
                    <span className="rounded-full border border-indigo-400/40 bg-indigo-500/15 px-2.5 py-0.5 font-mono text-xs text-indigo-300">
                      Early Access
                    </span>
                  </div>
                  <div className="mt-4 flex items-baseline gap-1">
                    <span className="text-4xl font-bold text-white">$25</span>
                    <span className="text-sm text-zinc-400">/ seat / mo</span>
                  </div>
                  <p className="mt-3 text-sm text-zinc-300">
                    Shared org specs, PR drift enforcement, Slack approvals, and centralized
                    audit logs.{" "}
                    <strong className="text-indigo-200">
                      Stakeholder Reviewers (PM, Finance, Security) are always free.
                    </strong>
                  </p>
                  <ul className="mt-6 space-y-2.5 text-sm text-zinc-200">
                    {[
                      "Shared org guardrail packs across repos, with version & adoption tracking",
                      "GitHub PR Drift Bot — silent when clean, flags drift & lets reviewers approve with /railspec ack",
                      "Slack approval prompts for risky actions with auto-expiring signed waivers",
                      "30–90 day searchable team audit log with CSV/JSON export",
                      "Hosted Studio with Git sync, BYOK, and free stakeholder reviewers",
                      "Zero lock-in: local intent.yaml, lockfiles & hooks keep working even offline",
                    ].map((item) => (
                      <li key={item} className="flex items-start gap-2.5">
                        <CheckIcon className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="mt-8">
                  <button
                    type="button"
                    onClick={() => setTeamsModalOpen(true)}
                    className="block w-full text-center rounded-lg bg-indigo-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-400 transition cursor-pointer"
                  >
                    Join Teams Early Access
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* FAQ Section (matches FAQPage JSON-LD for SEO & AI Search Optimization) */}
        <section id="faq" className="py-20 sm:py-24 border-b border-zinc-800/70">
          <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl">
              <span className="font-mono text-xs uppercase tracking-wider text-indigo-400">
                Frequently Asked Questions
              </span>
              <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
                Common questions about RailSpec
              </h2>
            </div>

            <div className="mt-10 divide-y divide-zinc-800 rounded-2xl border border-zinc-800 bg-zinc-900/40">
              {[
                {
                  q: "What is RailSpec?",
                  a: "RailSpec is an open-source (Apache-2.0) CLI, MCP server, PreToolUse hook, and visual Studio backed by a single diffable intent.yaml file. You describe a feature in plain English, and your coding agent binds ambiguous terms to your real schema and works through edge cases with you. RailSpec then compiles locked edge cases into Vitest or pytest tests, enforces hard invariants on tool calls deterministically (no LLM in the loop), and flags spec-to-code drift in CI.",
                },
                {
                  q: "Does RailSpec require an external LLM API key inside AI coding agents?",
                  a: "No. When installed in Antigravity, Claude Code, Claude Desktop, OpenAI Codex, or Grok Build/Cursor, your host coding agent supplies the reasoning directly via RailSpec's MCP tools. The standalone web Studio also boots immediately in Offline Demo Mode with no API key required.",
                },
                {
                  q: "How do I stop a coding agent from force pushing or running destructive git commands?",
                  a: "Add a shell invariant to intent.yaml — for example, id: no-force-push, rule: \"command !invokes 'git push --force'\", tools: [\"shell\"], and on_violation: \"block_call\". Where a PreToolUse hook is installed (Claude Code, Antigravity, Codex CLI, or Cursor), RailSpec blocks the command before it runs. Because !invokes is token-aware, chained commands like \"npm test && git push --force\" are caught while harmless commands like grep \"--force\" are allowed. The same pattern covers git commit --no-verify, git reset --hard, and similar shell commands.",
                  link: {
                    href: "/docs/guardrails",
                    docSection: "guardrails" as DocSectionId,
                    label: "See the Guardrails DSL reference",
                  },
                },
                {
                  q: "How do RailSpec's deterministic MCP guardrails work?",
                  a: "RailSpec evaluates invariants[] in pure TypeScript with no eval and no LLM in the loop. It supports conditional rules (when), token-aware shell command rules (such as command !invokes 'git push --force' while avoiding false matches on grep or commit messages), bounded regex matching, and portable tool scopes via an MCP server, transparent upstream MCP proxy, or PreToolUse agent hooks.",
                },
                {
                  q: "What is the difference between a repo-wide intent.yaml and a per-feature specs/<feature>.intent.yaml?",
                  a: "Your root intent.yaml holds repo-wide coding guardrails (such as blocking destructive shell commands, .env writes, or force pushes) that PreToolUse hooks enforce automatically on every agent tool call across the repository. Per-feature specs under specs/<feature>.intent.yaml keep each feature's intent, schema bindings, entrypoint, and edge-case assertions compact and human-auditable instead of growing one giant file—and they continue protecting that feature during future work through compiled assertion tests and railspec drift --all in tests and CI. If a feature introduces a guardrail you want enforced globally on every tool call, add it to root intent.yaml or pull it in via extends.",
                },
                {
                  q: "How is RailSpec different from AGENTS.md, CLAUDE.md, or .cursorrules?",
                  a: "Prompt instruction files are advisory—models can forget, misinterpret, or ignore them as context grows. RailSpec's intent.yaml is a Zod-validated executable contract: it compiles locked edge cases into runnable Vitest or pytest suites, enforces deterministic PreToolUse guardrails outside the LLM, and verifies spec-to-code drift in CI.",
                },
                {
                  q: "Do I have to run RailSpec commands manually, or does it enforce things automatically?",
                  a: "Once installed, PreToolUse hooks run automatically and locally (no LLM or network call) on every tool call to block or require approval for violations of your root intent.yaml and direct edits to @railspec-generated assertion files. Drift checks run automatically via your agent's MCP workflow after code changes and in CI via railspec drift --all.",
                },
                {
                  q: "How does RailSpec stop an AI agent from cheating by editing or skipping tests?",
                  a: "Compiled Vitest and pytest suites include a @railspec-generated provenance header with an assertion SHA-256 hash. PreToolUse hooks block direct edits to those generated test files, and railspec diff-gate inspects diffs to reject .skip(), @ts-ignore, # type: ignore, entrypoint mocking, or weakened intent.yaml invariants.",
                },
                {
                  q: "What is contract drift and how does RailSpec catch it?",
                  a: "Contract drift happens when code, tests, or schemas evolve out of sync with your spec. RailSpec's Tier 1 drift engine deterministically catches stale binding offsets, renamed file#symbol references, unparseable invariants, missing locked assertion IDs in test files, and weakened PR guardrails (railspec drift --base main), paired with a Tier 2 semantic review checklist.",
                },
                {
                  q: "Can teams share baseline guardrails across multiple repositories?",
                  a: "Yes. You can author reusable kind: pack specs and include them in any repo via extends:. RailSpec resolves pack inheritance deterministically, locks pack digests offline in intent.lock.yaml, and flags any baseline override (overrides[] with mandatory reasons) during drift checks and PR reviews.",
                },
                {
                  q: "How do human approvals (require_approval) and signed waivers work?",
                  a: "When an invariant triggers require_approval, approvers can issue Ed25519-signed waiver tokens scoped either once (pinned to the exact tool payload SHA-256 hash) or timeboxed (capped at 4 hours). Rules support allow_self_approval: false, offline_fallback (fail_closed or local_ask), and local revocation via railspec waiver list and railspec waiver revoke.",
                },
                {
                  q: "What does the audit log record, and do secrets ever leave my machine?",
                  a: "Guardrail decisions are redacted client-side to strip credentials (such as Bearer tokens and API keys) before writing to a bounded local spool (~/.railspec/audit-spool.jsonl), inspectable with railspec audit tail and railspec audit preview. Optional team sync flushes only redacted events via railspec audit flush.",
                },
                {
                  q: "Can non-engineers review specs, and what if my IDE does not support embedded MCP Apps?",
                  a: "RailSpec Studio includes a Plain-English Review Mode that renders definitions, edge-case decisions, and weakened-guardrail callouts without raw YAML. For terminal CLIs or IDEs without embedded MCP Apps, run npx railspec studio --spec ./intent.yaml to open a local, token-authenticated Studio in your browser.",
                },
                {
                  q: "How do I install RailSpec and wire it into my project?",
                  a: "RailSpec requires Node.js 20 or later and is live on npm as railspec. Run npx railspec init to create an intent.yaml spec, npx railspec compile --format vitest (or pytest) to generate tests, or npx railspec setup antigravity|claude|codex|cursor to connect your AI coding agent.",
                },
              ].map((item, idx) => (
                <details
                  key={item.q}
                  open={idx === 0}
                  className="group p-5 sm:p-6"
                >
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm sm:text-base font-semibold text-zinc-100 marker:content-none">
                    <span>{item.q}</span>
                    <span
                      className="font-mono text-indigo-400 transition-transform group-open:rotate-45"
                      aria-hidden="true"
                    >
                      +
                    </span>
                  </summary>
                  <p className="mt-3 text-sm leading-relaxed text-zinc-400">
                    {item.a}
                    {"link" in item && item.link && (
                      <>
                        {" "}
                        <a
                          href={item.link.href}
                          onClick={(e) => {
                            if (
                              !e.metaKey &&
                              !e.ctrlKey &&
                              !e.shiftKey &&
                              !e.altKey &&
                              e.button === 0
                            ) {
                              e.preventDefault();
                              onOpenDocs(item.link.docSection);
                            }
                          }}
                          className="font-medium text-indigo-400 hover:text-indigo-300 underline underline-offset-2 transition"
                        >
                          {item.link.label} →
                        </a>
                      </>
                    )}
                  </p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* Documentation Hub Section */}
        <section
          id="docs"
          className="border-y border-zinc-800/80 bg-zinc-900/20 py-20 sm:py-24"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-end">
              <div>
                <p className="font-mono text-xs font-semibold uppercase tracking-wider text-indigo-400">
                  Documentation
                </p>
                <h2 className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl">
                  Everything explained in detail
                </h2>
                <p className="mt-3 max-w-2xl text-sm sm:text-base text-zinc-400">
                  Dive into the complete{" "}
                  <code className="font-mono text-indigo-300">intent.yaml</code>{" "}
                  schema, guardrail operators, CLI flags, MCP server tools,
                  drift &amp; <code className="font-mono text-indigo-300">diff-gate</code>,
                  and team policy packs.
                </p>
              </div>
              <a
                href="/docs"
                onClick={(e) => {
                  e.preventDefault();
                  onOpenDocs("overview");
                }}
                className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl border border-indigo-500/40 bg-indigo-500/10 px-4 py-2 text-xs font-semibold text-indigo-300 hover:bg-indigo-500/20 transition"
              >
                <span>Open Full Docs</span>
                <span aria-hidden="true">→</span>
              </a>
            </div>

            {/* Featured Guide Callout */}
            <a
              href="/guides/stop-ai-coding-agents-from-changing-tests"
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                  e.preventDefault();
                  onOpenGuides("stop-ai-coding-agents-from-changing-tests");
                }
              }}
              className="mt-10 group flex flex-col justify-between gap-4 rounded-2xl border border-indigo-500/35 bg-gradient-to-r from-indigo-950/40 via-zinc-950/90 to-zinc-950 p-6 sm:flex-row sm:items-center hover:border-indigo-400/60 transition"
            >
              <div className="max-w-2xl">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-0.5 font-mono text-[11px] font-medium text-indigo-300">
                    Featured Guide
                  </span>
                  <span className="text-xs text-zinc-400">
                    Guardrails &amp; CI · 7 min read
                  </span>
                </div>
                <h3 className="mt-2.5 text-lg font-bold text-white group-hover:text-indigo-200 transition">
                  How to Stop AI Coding Agents from Changing Your Tests
                </h3>
                <p className="mt-1.5 text-xs sm:text-sm leading-relaxed text-zinc-400">
                  Lock edge cases in <code className="font-mono text-indigo-300">intent.yaml</code>, compile immutable{" "}
                  <code className="font-mono text-indigo-300">@railspec-generated</code> Vitest/pytest suites, block direct test edits locally with{" "}
                  <code className="font-mono text-indigo-300">PreToolUse</code> hooks, and reject{" "}
                  <code className="font-mono text-indigo-300">.skip()</code> or <code className="font-mono text-indigo-300">@ts-ignore</code> with{" "}
                  <code className="font-mono text-indigo-300">railspec diff-gate</code>.
                </p>
              </div>
              <div className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-indigo-300 group-hover:text-indigo-200">
                <span>Read the guide</span>
                <span aria-hidden="true">→</span>
              </div>
            </a>

            <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {(
                [
                  {
                    id: "intent-yaml",
                    tag: "IR v0.1 / v0.2",
                    title: "intent.yaml Schema",
                    desc: "Top-level fields, intent.entrypoint, bindings[], assertions[], invariants[], and repo vs. per-feature layouts.",
                  },
                  {
                    id: "guardrails",
                    tag: "Runtime",
                    title: "Deterministic Guardrails",
                    desc: "All 16 operators, token-aware !invokes shell rules, conditional when clauses, portable tool groups, and severity.",
                  },
                  {
                    id: "cli",
                    tag: "Terminal & CI",
                    title: "CLI Reference",
                    desc: "Every railspec command and flag: init, validate, compile, guard, hook, drift, diff-gate, verify, rollback, and studio.",
                  },
                  {
                    id: "mcp-and-agents",
                    tag: "Agents",
                    title: "MCP Server & Proxy",
                    desc: "All 13 railspec-mcp tools, embedded MCP App Studio side pane, and wrapping any stdio MCP server with --enforce-only.",
                  },
                  {
                    id: "drift-and-diff-gate",
                    tag: "Verification",
                    title: "Drift, Tests & diff-gate",
                    desc: "Vitest/pytest compilation with @railspec-generated SHA-256 headers, Tier 1/2 drift checks, and anti-tampering CI gates.",
                  },
                  {
                    id: "packs-waivers-audit",
                    tag: "Teams",
                    title: "Packs, Waivers & Audit",
                    desc: "Shared kind: pack baselines via extends: and intent.lock.yaml, Ed25519 waivers, and client-side redacted audit spools.",
                  },
                ] as const
              ).map((card) => (
                <a
                  key={card.id}
                  href={`/docs/${card.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    onOpenDocs(card.id);
                  }}
                  className="group flex flex-col justify-between rounded-2xl border border-zinc-800/90 bg-zinc-950/70 p-5 hover:border-indigo-500/40 hover:bg-zinc-900/60 transition"
                >
                  <div>
                    <span className="inline-flex rounded-full border border-zinc-800 bg-zinc-900 px-2.5 py-0.5 font-mono text-[11px] text-indigo-300">
                      {card.tag}
                    </span>
                    <h3 className="mt-3 text-base font-semibold text-zinc-100 group-hover:text-white">
                      {card.title}
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                      {card.desc}
                    </p>
                  </div>
                  <div className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-indigo-400 group-hover:text-indigo-300">
                    <span>Read guide</span>
                    <span aria-hidden="true">→</span>
                  </div>
                </a>
              ))}
            </div>
          </div>
        </section>

        {/* Final Open-Source CTA */}
        <section className="py-20 sm:py-24">
          <div className="mx-auto max-w-4xl px-4 text-center sm:px-6 lg:px-8">
            <div className="mx-auto mb-5 flex justify-center">
              <RailSpecLogo className="w-12 h-12" />
            </div>
            <h2 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">
              Ready to ship verifiable AI workflows?
            </h2>
            <p className="mx-auto mt-4 max-w-xl text-base text-zinc-400">
              Try the interactive RailSpec Studio right in your browser, or install{" "}
              <code className="font-mono text-sm text-indigo-300">railspec</code>{" "}
              from npm and wire deterministic guardrails into your coding agent today.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => onOpenStudio()}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-indigo-600 px-6 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-950/70 hover:bg-indigo-500 transition cursor-pointer"
              >
                <span>Launch RailSpec Studio</span>
                <span aria-hidden="true">→</span>
              </button>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-5 py-2.5 text-sm font-medium text-zinc-200 hover:border-zinc-600 hover:text-white transition"
              >
                <GitHubIcon className="w-4 h-4" />
                <span>Explore on GitHub</span>
              </a>
              <a
                href={NPM_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/60 px-5 py-2.5 text-sm font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
              >
                <NpmIcon className="w-4 h-4 text-rose-400" />
                <span>View on npm</span>
              </a>
            </div>

            <EmailSignupForm />
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-zinc-800/80 bg-zinc-950 py-10">
        <div className="mx-auto flex max-w-7xl flex-col items-center gap-4 px-4 text-xs text-zinc-500 sm:px-6 lg:px-8">
          <div className="flex w-full flex-col items-center justify-between gap-4 sm:flex-row sm:items-start">
            <div className="flex max-w-xl flex-col items-start gap-2">
              <div className="flex items-center gap-2.5">
                <RailSpecLogo className="w-5 h-5" />
                <span>
                  Apache-2.0 License · Copyright 2026{" "}
                  <strong className="font-medium text-zinc-300">
                    LoopGain Technologies Inc.
                  </strong>
                </span>
              </div>
              <p className="text-left leading-relaxed text-zinc-500">
                Antigravity, Claude, Codex, Cursor, Grok, GitHub and Slack are
                trademarks of their respective owners. Mentioning them describes
                compatibility only; RailSpec is not affiliated with or endorsed
                by them.
              </p>
            </div>

            <nav aria-label="Footer">
              <ul className="flex flex-wrap items-center gap-5 text-zinc-400">
                <li>
                  <a
                    href="/guides"
                    onClick={(e) => {
                      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                        e.preventDefault();
                        onOpenGuides(undefined);
                      }
                    }}
                    className="hover:text-zinc-200 transition"
                  >
                    Guides
                  </a>
                </li>
                <li>
                  <a
                    href="/docs"
                    onClick={(e) => {
                      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                        e.preventDefault();
                        onOpenDocs("overview");
                      }
                    }}
                    className="hover:text-zinc-200 transition"
                  >
                    Docs
                  </a>
                </li>
                <li>
                  <a
                    href="/studio"
                    onClick={(e) => {
                      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                        e.preventDefault();
                        onOpenStudio();
                      }
                    }}
                    className="hover:text-zinc-200 transition"
                  >
                    Studio
                  </a>
                </li>
                <li>
                  <a
                    href={GITHUB_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-zinc-200 transition"
                  >
                    GitHub
                  </a>
                </li>
                <li>
                  <a
                    href={NPM_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-zinc-200 transition"
                  >
                    npm
                  </a>
                </li>
                <li>
                  <a
                    href={`${GITHUB_URL}/issues`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-zinc-200 transition"
                  >
                    Issues
                  </a>
                </li>
                <li>
                  <a
                    href={`${GITHUB_URL}/blob/main/CONTRIBUTING.md`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-zinc-200 transition"
                  >
                    Contributing
                  </a>
                </li>
                <li>
                  <a
                    href={`${GITHUB_URL}/blob/main/LICENSE`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-zinc-200 transition"
                  >
                    License
                  </a>
                </li>
                <li>
                  <a
                    href="/llms.txt"
                    className="font-mono hover:text-zinc-200 transition"
                  >
                    llms.txt
                  </a>
                </li>
              </ul>
            </nav>
          </div>
        </div>
      </footer>

      <TeamsWaitlistModal
        open={teamsModalOpen}
        onClose={() => setTeamsModalOpen(false)}
      />
    </div>
  );
}

const CLIENT_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function EmailSignupForm() {
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [status, setStatus] = useState<"idle" | "submitting" | "success" | "error">("idle");
  const [feedback, setFeedback] = useState("");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || !CLIENT_EMAIL_PATTERN.test(trimmed)) {
      setStatus("error");
      setFeedback("Please enter a valid email address.");
      return;
    }

    setStatus("submitting");
    setFeedback("");

    try {
      const response = await fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimmed, website }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };

      if (!response.ok) {
        setStatus("error");
        setFeedback(
          data.error || "Could not complete signup right now. Please try again later."
        );
        return;
      }

      setStatus("success");
      setFeedback(data.message || "You're subscribed to RailSpec updates.");
      setEmail("");
      setWebsite("");
    } catch {
      setStatus("error");
      setFeedback("Network error. Please check your connection and try again.");
    }
  }

  return (
    <div
      id="updates"
      className="mx-auto mt-12 max-w-xl rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-6 text-left shadow-xl shadow-black/20 sm:p-7"
    >
      <h3 className="text-base font-semibold text-white">
        Stay in the loop on RailSpec
      </h3>
      <p className="mt-1.5 text-sm text-zinc-400">
        Get release notes, new agent integrations, and updates on upcoming
        hosted &amp; team features.
      </p>

      <form
        onSubmit={handleSubmit}
        noValidate
        className="mt-4 flex flex-col gap-2.5 sm:flex-row"
      >
        <label htmlFor="railspec-updates-email" className="sr-only">
          Email address
        </label>
        <input
          id="railspec-updates-email"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          required
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (status === "error") {
              setStatus("idle");
              setFeedback("");
            }
          }}
          disabled={status === "submitting"}
          placeholder="you@company.com"
          aria-invalid={status === "error"}
          className="min-h-11 flex-1 rounded-xl border border-zinc-700/90 bg-zinc-950/90 px-3.5 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-60"
        />

        {/* Honeypot field for bot mitigation */}
        <label htmlFor="railspec-updates-website" className="sr-only">
          Website
        </label>
        <input
          id="railspec-updates-website"
          type="text"
          name="website"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
          className="sr-only"
        />

        <button
          type="submit"
          disabled={status === "submitting"}
          className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-md shadow-indigo-950/60 hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60 transition cursor-pointer"
        >
          {status === "submitting" ? "Subscribing…" : "Subscribe"}
        </button>
      </form>

      {status === "success" && (
        <p
          role="status"
          className="mt-3 text-xs font-medium text-emerald-400"
        >
          {feedback}
        </p>
      )}
      {status === "error" && (
        <p role="alert" className="mt-3 text-xs font-medium text-rose-400">
          {feedback}
        </p>
      )}

      <p className="mt-3 text-xs leading-relaxed text-zinc-500">
        By subscribing, you agree to get RailSpec release notes and product
        updates by email from LoopGain Technologies Inc.,{" "}
        {SENDER_MAILING_ADDRESS},{" "}
        <a
          href={`mailto:${SENDER_CONTACT_EMAIL}`}
          className="underline hover:text-zinc-300"
        >
          {SENDER_CONTACT_EMAIL}
        </a>
        . You can unsubscribe at any time. No spam, no third-party tracking.
      </p>
    </div>
  );
}
