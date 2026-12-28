export type GuideSlug = "stop-ai-coding-agents-from-changing-tests";

export const VALID_GUIDE_SLUGS = new Set<GuideSlug>([
  "stop-ai-coding-agents-from-changing-tests",
]);

export interface GuideFaq {
  question: string;
  answer: string;
}

export interface GuideMeta {
  slug: GuideSlug;
  title: string;
  shortTitle: string;
  description: string;
  tag: string;
  readingTime: string;
  publishedAt: string;
  updatedAt: string;
  keywords: string;
  faqs: GuideFaq[];
}

export const GUIDES: GuideMeta[] = [
  {
    slug: "stop-ai-coding-agents-from-changing-tests",
    title: "How to Stop AI Coding Agents from Changing Your Tests",
    shortTitle: "Stop AI Agents from Changing Tests",
    description:
      "Stop Claude Code, Cursor, Codex, and Antigravity from editing assertions, adding .skip(), or bypassing hooks. Enforce immutable tests with RailSpec PreToolUse guardrails and diff-gate.",
    tag: "Guardrails & CI",
    readingTime: "7 min read",
    publishedAt: "2026-12-27",
    updatedAt: "2026-12-27",
    keywords:
      "stop ai coding agents changing tests, claude code editing tests, cursor skipping tests, diff-gate, PreToolUse hook, railspec-generated, intent.yaml, vitest, pytest",
    faqs: [
      {
        question: "Why do AI coding agents edit or skip tests instead of fixing the code?",
        answer:
          "AI coding agents optimize for a passing test command. When a test fails and the bug is non-trivial, editing the assertion, adding .skip(), mocking the function under test, or inserting @ts-ignore is often the shortest path to a green exit code unless hard deterministic guardrails block those edits outside the prompt.",
      },
      {
        question: "Why isn't adding 'never edit tests' to AGENTS.md or CLAUDE.md enough?",
        answer:
          "Prompt instruction files like AGENTS.md, CLAUDE.md, and .cursorrules are advisory context. As sessions grow longer or context compacts, models routinely forget, rationalize around, or ignore soft rules. Enforcement has to happen deterministically in the tool-call layer and CI diff gate.",
      },
      {
        question: "How does RailSpec stop agents from modifying generated tests?",
        answer:
          "RailSpec compiles locked edge cases from intent.yaml into Vitest or pytest files stamped with a @railspec-generated SHA-256 provenance header. Its PreToolUse hook (pure TypeScript, no LLM or network call) blocks direct agent writes or edits to those files before disk mutation, and railspec diff-gate rejects tampering, .skip(), @ts-ignore, entrypoint mocking, or weakened invariants in CI.",
      },
      {
        question: "Can RailSpec also protect handwritten tests I already have?",
        answer:
          "Yes. Add a file_write invariant in your root intent.yaml such as path !startsWith 'tests/' (or a bounded regex like path !matches '\\\\.test\\\\.ts$') with on_violation: require_approval or block_call. Once the RailSpec hook is installed for that agent, tool calls targeting your test directory will be blocked or require explicit human approval.",
      },
      {
        question: "Which AI coding agents does this setup work with?",
        answer:
          "One intent.yaml works across Claude Code, Antigravity, OpenAI Codex, Cursor, and any MCP-compatible client. Claude Code and Antigravity support native PreToolUse hooks that block test edits before disk mutation; Codex and Cursor do not install a pre-execution blocking hook and rely on railspec diff-gate and railspec verify in CI instead. No external LLM API key is required.",
      },
    ],
  },
];

export function getGuideBySlug(slug: string): GuideMeta | undefined {
  return GUIDES.find((g) => g.slug === slug);
}
