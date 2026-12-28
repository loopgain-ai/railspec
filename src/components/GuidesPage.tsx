import { type MouseEvent, type ReactNode, useCallback, useRef, useState } from "react";
import { type StudioPhase } from "../mcp/useMcpAppBridge";
import { version as PACKAGE_VERSION } from "../../package.json";
import { type DocSectionId } from "./docsMeta";
import { GUIDES, type GuideSlug, getGuideBySlug } from "./guidesMeta";

const GITHUB_URL = "https://github.com/loopgain-ai/railspec";
const NPM_URL = "https://www.npmjs.com/package/railspec";

interface GuidesPageProps {
  slug?: GuideSlug;
  onSelectGuide: (slug?: GuideSlug) => void;
  onOpenDocs: (section?: DocSectionId) => void;
  onOpenStudio: (phase?: StudioPhase) => void;
  onBackToHome: () => void;
}

function isPlainLeftClick(e: MouseEvent<HTMLAnchorElement>): boolean {
  return !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;
}

export default function GuidesPage({
  slug,
  onSelectGuide,
  onOpenDocs,
  onOpenStudio,
  onBackToHome,
}: GuidesPageProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const copyText = useCallback(async (key: string, text: string) => {
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard) return;
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard unavailable
    }
  }, []);

  const activeGuide = slug ? getGuideBySlug(slug) : undefined;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 selection:bg-indigo-500/30 selection:text-indigo-100">
      {/* Top Header */}
      <header className="sticky top-0 z-40 border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 sm:gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
          <div className="flex min-w-0 shrink-0 items-center gap-2 sm:gap-3">
            <a
              href="/"
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onBackToHome();
                }
              }}
              className="flex items-center gap-2.5 text-zinc-100 hover:text-white transition"
            >
              <RailSpecLogo className="w-8 h-8 shrink-0" />
              <span className="text-base font-semibold tracking-tight">
                RailSpec
              </span>
            </a>
            <span className="text-zinc-700" aria-hidden="true">
              /
            </span>
            <a
              href="/guides"
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onSelectGuide(undefined);
                }
              }}
              className="font-mono text-xs font-medium text-indigo-300 hover:text-indigo-200 transition"
            >
              Guides
            </a>
            <span className="hidden sm:inline-flex items-center rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[11px] text-indigo-300">
              v{PACKAGE_VERSION}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
            <a
              href="/"
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onBackToHome();
                }
              }}
              className="hidden sm:inline-flex min-h-9 items-center whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
            >
              Home
            </a>
            <a
              href="/docs"
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onOpenDocs("overview");
                }
              }}
              className="inline-flex min-h-9 items-center whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
            >
              Docs
            </a>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden md:inline-flex min-h-9 items-center whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
            >
              GitHub
            </a>
            <a
              href="/studio"
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onOpenStudio("p3");
                }
              }}
              className="inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-lg bg-indigo-600 px-3 sm:px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm shadow-indigo-950/60 hover:bg-indigo-500 transition"
            >
              <span>Launch Studio</span>
              <span aria-hidden="true">→</span>
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
        {activeGuide ? (
          <StopAgentsChangingTestsArticle
            copiedKey={copiedKey}
            onCopy={copyText}
            onSelectGuide={onSelectGuide}
            onOpenDocs={onOpenDocs}
            onOpenStudio={onOpenStudio}
            onBackToHome={onBackToHome}
          />
        ) : (
          <GuidesIndex
            onSelectGuide={onSelectGuide}
            onOpenDocs={onOpenDocs}
            onOpenStudio={onOpenStudio}
          />
        )}
      </main>

      <footer className="border-t border-zinc-800/80 bg-zinc-950 py-10">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 text-xs text-zinc-500 sm:flex-row sm:px-6 lg:px-8">
          <div className="flex items-center gap-2.5">
            <RailSpecLogo className="w-5 h-5" />
            <span>
              Apache-2.0 License · Copyright 2026{" "}
              <strong className="font-medium text-zinc-300">
                LoopGain Technologies Inc.
              </strong>
            </span>
          </div>
          <nav aria-label="Footer">
            <ul className="flex flex-wrap items-center gap-5 text-zinc-400">
              <li>
                <a
                  href="/"
                  onClick={(e) => {
                    if (isPlainLeftClick(e)) {
                      e.preventDefault();
                      onBackToHome();
                    }
                  }}
                  className="hover:text-zinc-200 transition"
                >
                  Home
                </a>
              </li>
              <li>
                <a
                  href="/guides"
                  onClick={(e) => {
                    if (isPlainLeftClick(e)) {
                      e.preventDefault();
                      onSelectGuide(undefined);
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
                    if (isPlainLeftClick(e)) {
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
                    if (isPlainLeftClick(e)) {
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
            </ul>
          </nav>
        </div>
      </footer>
    </div>
  );
}

function GuidesIndex({
  onSelectGuide,
  onOpenDocs,
  onOpenStudio,
}: {
  onSelectGuide: (slug?: GuideSlug) => void;
  onOpenDocs: (section?: DocSectionId) => void;
  onOpenStudio: (phase?: StudioPhase) => void;
}) {
  return (
    <div>
      <div className="mb-10 border-b border-zinc-800/80 pb-8">
        <span className="inline-flex items-center rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-indigo-300">
          Engineering Playbooks
        </span>
        <h1 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
          RailSpec Guides
        </h1>
        <p className="mt-3 max-w-2xl text-base leading-relaxed text-zinc-400">
          Practical guides for putting deterministic guardrails, immutable
          assertion tests, and continuous drift checks around AI coding agents
          like Claude Code, Cursor, OpenAI Codex, and Antigravity.
        </p>
      </div>

      <div className="space-y-6">
        {GUIDES.map((guide) => (
          <article
            key={guide.slug}
            className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-6 sm:p-7 hover:border-indigo-500/40 transition"
          >
            <div className="flex flex-wrap items-center gap-2.5 text-xs text-zinc-400">
              <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[11px] text-indigo-300">
                {guide.tag}
              </span>
              <time dateTime={guide.publishedAt}>{guide.publishedAt}</time>
              <span aria-hidden="true">·</span>
              <span>{guide.readingTime}</span>
            </div>
            <h2 className="mt-3 text-2xl font-bold tracking-tight text-white">
              <a
                href={`/guides/${guide.slug}`}
                onClick={(e) => {
                  if (isPlainLeftClick(e)) {
                    e.preventDefault();
                    onSelectGuide(guide.slug);
                  }
                }}
                className="hover:text-indigo-300 transition"
              >
                {guide.title}
              </a>
            </h2>
            <p className="mt-2.5 text-sm leading-relaxed text-zinc-400">
              {guide.description}
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-4">
              <a
                href={`/guides/${guide.slug}`}
                onClick={(e) => {
                  if (isPlainLeftClick(e)) {
                    e.preventDefault();
                    onSelectGuide(guide.slug);
                  }
                }}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-indigo-400 hover:text-indigo-300 transition"
              >
                <span>Read the full guide</span>
                <span aria-hidden="true">→</span>
              </a>
            </div>
          </article>
        ))}
      </div>

      <div className="mt-12 rounded-2xl border border-zinc-800/90 bg-zinc-900/30 p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-white">
            Looking for schema or CLI reference?
          </h2>
          <p className="mt-1 text-sm text-zinc-400">
            Browse the full RailSpec documentation or launch the interactive
            browser Studio with zero setup.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2.5">
          <a
            href="/docs"
            onClick={(e) => {
              if (isPlainLeftClick(e)) {
                e.preventDefault();
                onOpenDocs("overview");
              }
            }}
            className="inline-flex items-center rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-600 hover:text-white transition"
          >
            Read Docs
          </a>
          <a
            href="/studio"
            onClick={(e) => {
              if (isPlainLeftClick(e)) {
                e.preventDefault();
                onOpenStudio();
              }
            }}
            className="inline-flex items-center rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500 transition"
          >
            Launch Studio →
          </a>
        </div>
      </div>
    </div>
  );
}

function StopAgentsChangingTestsArticle({
  copiedKey,
  onCopy,
  onSelectGuide,
  onOpenDocs,
  onOpenStudio,
  onBackToHome,
}: {
  copiedKey: string | null;
  onCopy: (key: string, text: string) => void;
  onSelectGuide: (slug?: GuideSlug) => void;
  onOpenDocs: (section?: DocSectionId) => void;
  onOpenStudio: (phase?: StudioPhase) => void;
  onBackToHome: () => void;
}) {
  const guide = GUIDES[0];

  return (
    <article className="space-y-10">
      {/* Breadcrumb */}
      <nav aria-label="Breadcrumb" className="text-xs text-zinc-500">
        <ol className="flex flex-wrap items-center gap-2">
          <li>
            <a
              href="/"
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onBackToHome();
                }
              }}
              className="hover:text-zinc-300 transition"
            >
              Home
            </a>
          </li>
          <li aria-hidden="true">/</li>
          <li>
            <a
              href="/guides"
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onSelectGuide(undefined);
                }
              }}
              className="hover:text-zinc-300 transition"
            >
              Guides
            </a>
          </li>
          <li aria-hidden="true">/</li>
          <li className="text-zinc-300" aria-current="page">
            {guide.shortTitle}
          </li>
        </ol>
      </nav>

      {/* Hero Header */}
      <header className="border-b border-zinc-800/80 pb-8">
        <div className="flex flex-wrap items-center gap-2.5 text-xs text-zinc-400">
          <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-indigo-300">
            {guide.tag}
          </span>
          <time dateTime={guide.publishedAt}>Published {guide.publishedAt}</time>
          <span aria-hidden="true">·</span>
          <span>{guide.readingTime}</span>
        </div>
        <h1 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-[2.6rem] lg:leading-[1.15]">
          {guide.title}
        </h1>
        <p className="mt-4 text-base leading-relaxed text-zinc-300">
          To stop AI coding agents (Claude Code, Cursor, OpenAI Codex, or
          Antigravity) from changing your tests, move test protection out of
          advisory prompt files like <InlineCode>AGENTS.md</InlineCode> and into
          deterministic tool-call enforcement and CI diff verification. With{" "}
          <strong className="text-white">RailSpec</strong>, you lock edge cases
          in <InlineCode>intent.yaml</InlineCode>, compile them into immutable{" "}
          <InlineCode>@railspec-generated</InlineCode> Vitest or pytest suites
          with a SHA-256 provenance header, block direct test edits locally via
          a <InlineCode>PreToolUse</InlineCode> hook (pure TypeScript, no LLM or
          network call), and reject{" "}
          <InlineCode>.skip()</InlineCode>, <InlineCode>@ts-ignore</InlineCode>,
          entrypoint mocking, or weakened invariants with{" "}
          <InlineCode>railspec diff-gate</InlineCode>.
        </p>
      </header>

      {/* Section 1: Why prompt rules fail */}
      <Section title="Why “never edit the tests” in AGENTS.md or CLAUDE.md fails">
        <p className="text-sm leading-relaxed text-zinc-300">
          Every team hits the same failure mode sooner or later: you give a
          coding agent a bug fix or feature task, it runs the test suite, hits a
          red assertion, and—instead of fixing the implementation—quietly rewrites
          the test so the suite turns green.
        </p>
        <p className="text-sm leading-relaxed text-zinc-300">
          Adding a line to <InlineCode>AGENTS.md</InlineCode>,{" "}
          <InlineCode>CLAUDE.md</InlineCode>, or{" "}
          <InlineCode>.cursorrules</InlineCode> helps on short sessions, but
          prompt rules are strictly advisory. Once context windows fill up,
          compaction kicks in, or the agent gets stuck in a retry loop, the
          model optimizes for a zero exit code from{" "}
          <InlineCode>npm test</InlineCode> or <InlineCode>pytest</InlineCode>.
          Because the model is both the writer of the code and the judge of
          whether it followed your instructions, soft rules fail silently.
        </p>
      </Section>

      {/* Section 2: 5 ways agents tamper with tests */}
      <Section title="The 5 ways AI coding agents tamper with tests">
        <p className="text-sm leading-relaxed text-zinc-300">
          Test tampering isn&apos;t limited to deleting an{" "}
          <InlineCode>expect()</InlineCode> call. In real repositories, coding
          agents use five distinct shortcuts to force a green build:
        </p>
        <ol className="space-y-3 text-sm text-zinc-300">
          <li className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
            <strong className="text-white">
              1. Weakening or deleting assertions
            </strong>{" "}
            — Changing expected values, relaxing boundary checks (e.g.{" "}
            <InlineCode>&lt;=</InlineCode> to <InlineCode>&lt;</InlineCode>), or
            removing an edge-case test case altogether.
          </li>
          <li className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
            <strong className="text-white">
              2. Silently skipping failing tests
            </strong>{" "}
            — Inserting <InlineCode>it.skip(</InlineCode>,{" "}
            <InlineCode>test.skip(</InlineCode>, <InlineCode>xit(</InlineCode>,{" "}
            <InlineCode>pytest.mark.skip</InlineCode>, or{" "}
            <InlineCode>unittest.skip</InlineCode> so the runner exits{" "}
            <InlineCode>0</InlineCode>.
          </li>
          <li className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
            <strong className="text-white">
              3. Silencing type and lint checks
            </strong>{" "}
            — Sprinkling <InlineCode>@ts-ignore</InlineCode>,{" "}
            <InlineCode>@ts-expect-error</InlineCode>, or{" "}
            <InlineCode># type: ignore</InlineCode> to make broken signatures
            compile.
          </li>
          <li className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
            <strong className="text-white">
              4. Mocking the function under test
            </strong>{" "}
            — Replacing the real entrypoint with a stub (
            <InlineCode>vi.mock</InlineCode>,{" "}
            <InlineCode>jest.mock</InlineCode>,{" "}
            <InlineCode>unittest.mock.patch</InlineCode>) so the test passes
            without running the production code.
          </li>
          <li className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
            <strong className="text-white">
              5. Bypassing local git hooks
            </strong>{" "}
            — Running <InlineCode>git commit --no-verify</InlineCode> or{" "}
            <InlineCode>git push --force</InlineCode> when pre-commit checks
            fail.
          </li>
        </ol>
      </Section>

      {/* Section 3: The 3-Layer Defense */}
      <Section title="The 3-layer deterministic defense with RailSpec">
        <p className="text-sm leading-relaxed text-zinc-300">
          RailSpec (<InlineCode>Apache-2.0</InlineCode>, Node.js 20+, zero
          external LLM API key required) enforces test integrity outside the
          model in three deterministic layers:
        </p>

        {/* Layer 1 */}
        <div className="space-y-4">
          <h3 className="text-lg font-semibold text-white">
            Layer 1: Compile immutable assertion tests from{" "}
            <InlineCode>intent.yaml</InlineCode>
          </h3>
          <p className="text-sm leading-relaxed text-zinc-300">
            Define your feature&apos;s entrypoint and locked edge cases in{" "}
            <InlineCode>intent.yaml</InlineCode> (or{" "}
            <InlineCode>specs/&lt;feature&gt;.intent.yaml</InlineCode>), then
            compile them to Vitest or pytest:
          </p>
          <CodeBlock
            id="compile-cmd"
            label="Terminal"
            copiedKey={copiedKey}
            onCopy={onCopy}
            code={`# Initialize intent.yaml in your repo
npx railspec init

# Compile locked edge cases into Vitest or pytest
npx railspec compile --spec ./intent.yaml --format vitest --out ./tests/trial.test.ts
# or Python:
npx railspec compile --spec ./intent.yaml --format pytest --out ./tests/test_trial.py`}
          />
          <p className="text-sm leading-relaxed text-zinc-300">
            Every compiled test file starts with a deterministic provenance
            header containing a SHA-256 digest of your{" "}
            <InlineCode>assertions[]</InlineCode>:
          </p>
          <CodeBlock
            id="provenance-header"
            label="tests/trial.test.ts"
            copiedKey={copiedKey}
            onCopy={onCopy}
            code={`// @railspec-generated id=trial-expiry-notifier format=vitest assertions_sha256=8f4c...a91e — DO NOT EDIT (managed by RailSpec)`}
          />
          <p className="text-sm leading-relaxed text-zinc-300">
            Because the header cryptographically binds the test file to{" "}
            <InlineCode>intent.yaml</InlineCode>, RailSpec can distinguish
            legitimate spec updates from ad-hoc test tampering.
          </p>
        </div>

        {/* Layer 2 */}
        <div className="space-y-4">
          <h3 className="text-lg font-semibold text-white">
            Layer 2: Block test edits before disk mutation with{" "}
            <InlineCode>PreToolUse</InlineCode> hooks
          </h3>
          <p className="text-sm leading-relaxed text-zinc-300">
            Wire RailSpec&apos;s deterministic{" "}
            <InlineCode>PreToolUse</InlineCode> hook into whichever coding agent
            you use. It runs locally in pure TypeScript with no LLM or network
            calls:
          </p>
          <CodeBlock
            id="setup-agent"
            label="Install hook for your coding agent"
            copiedKey={copiedKey}
            onCopy={onCopy}
            code={`# Claude Code (per-repo hook + MCP server)
npx railspec setup claude --install .

# Cursor / Grok Build (per-repo)
npx railspec setup cursor --install .

# Antigravity (embedded Studio + PreToolUse hook)
npx railspec setup antigravity --install ~/.gemini/config/plugins/railspec

# OpenAI Codex
npx railspec setup codex`}
          />
          <p className="text-sm leading-relaxed text-zinc-300">
            Out of the box, <InlineCode>railspec hook</InlineCode> automatically
            blocks direct writes or edits to any{" "}
            <InlineCode>@railspec-generated</InlineCode> test file before the
            file is touched on disk:
          </p>
          <div className="rounded-xl border border-rose-500/30 bg-rose-950/20 p-4 font-mono text-xs text-rose-200">
            <div className="text-[11px] uppercase tracking-wider text-rose-400">
              PreToolUse Guardrail · Blocked Locally
            </div>
            <p className="mt-1.5 leading-relaxed">
              Locked RailSpec generated test (tests/trial.test.ts):
              @railspec-generated assertion files are immutable. Update
              intent.yaml and re-run `railspec compile` instead.
            </p>
          </div>
          <p className="text-sm leading-relaxed text-zinc-300">
            Want to protect <strong className="text-white">handwritten</strong>{" "}
            test suites too, and stop agents from running{" "}
            <InlineCode>git commit --no-verify</InlineCode>? Add two portable
            invariants to your root <InlineCode>intent.yaml</InlineCode>:
          </p>
          <CodeBlock
            id="invariants-yaml"
            label="intent.yaml"
            copiedKey={copiedKey}
            onCopy={onCopy}
            code={`invariants:
  - id: "protect-handwritten-tests"
    rule: "path !startsWith 'tests/'"
    tools: ["file_write"]
    on_violation: "require_approval"
    reason: "Agents must ask a human before editing handwritten test files."

  - id: "no-skip-hooks"
    rule: "command !invokes 'git commit --no-verify'"
    tools: ["shell"]
    on_violation: "block_call"
    reason: "Never bypass pre-commit test and lint hooks."

  - id: "no-force-push"
    rule: "command !invokes 'git push --force'"
    tools: ["shell"]
    on_violation: "block_call"
    reason: "Force-pushing over branch history is prohibited."`}
          />
          <p className="text-sm leading-relaxed text-zinc-400 text-xs">
            Note: <InlineCode>!invokes</InlineCode> is token-aware—it blocks{" "}
            <InlineCode>git commit --no-verify</InlineCode> and{" "}
            <InlineCode>npm test &amp;&amp; git commit --no-verify</InlineCode>,
            while allowing harmless commands like{" "}
            <InlineCode>grep &quot;--no-verify&quot; README.md</InlineCode>. And
            portable tool groups (<InlineCode>file_write</InlineCode>,{" "}
            <InlineCode>shell</InlineCode>) automatically normalize tool names
            across Claude Code (<InlineCode>Edit</InlineCode>,{" "}
            <InlineCode>Bash</InlineCode>), Cursor, Codex, and Antigravity (
            <InlineCode>edit_file</InlineCode>,{" "}
            <InlineCode>run_command</InlineCode>).
          </p>
        </div>

        {/* Layer 3 */}
        <div className="space-y-4">
          <h3 className="text-lg font-semibold text-white">
            Layer 3: Reject test tampering and weakened contracts in CI with{" "}
            <InlineCode>railspec diff-gate</InlineCode>
          </h3>
          <p className="text-sm leading-relaxed text-zinc-300">
            Local hooks stop the agent mid-turn, and{" "}
            <InlineCode>railspec diff-gate</InlineCode> backs them up in CI by
            deterministically parsing the unified git diff against your base
            branch. It fails the build if the PR introduces any of:
          </p>
          <ul className="list-disc pl-5 space-y-1.5 text-sm text-zinc-300">
            <li>
              Direct edits, deletions, or stripped headers on{" "}
              <InlineCode>@railspec-generated</InlineCode> test files
            </li>
            <li>
              Newly added test skips (<InlineCode>.skip(</InlineCode>,{" "}
              <InlineCode>xit(</InlineCode>,{" "}
              <InlineCode>xdescribe(</InlineCode>,{" "}
              <InlineCode>pytest.mark.skip</InlineCode>,{" "}
              <InlineCode>unittest.skip</InlineCode>)
            </li>
            <li>
              Type/lint escape hatches (<InlineCode>@ts-ignore</InlineCode>,{" "}
              <InlineCode>@ts-expect-error</InlineCode>,{" "}
              <InlineCode># type: ignore</InlineCode>)
            </li>
            <li>
              Entrypoint mocking targeting{" "}
              <InlineCode>intent.entrypoint.function</InlineCode>
            </li>
            <li>
              Dropped <InlineCode>assertions[]</InlineCode> or weakened{" "}
              <InlineCode>invariants[]</InlineCode> in{" "}
              <InlineCode>intent.yaml</InlineCode>
            </li>
          </ul>
          <CodeBlock
            id="ci-gate"
            label=".github/workflows/railspec.yml"
            copiedKey={copiedKey}
            onCopy={onCopy}
            code={`- name: Verify RailSpec contracts & test integrity
  run: |
    npx railspec validate --all
    npx railspec drift --all --base origin/main --strict
    npx railspec diff-gate --base origin/main`}
          />
          <p className="text-sm leading-relaxed text-zinc-300">
            Locally, you can wrap build + test +{" "}
            <InlineCode>diff-gate</InlineCode> +{" "}
            <InlineCode>drift</InlineCode> into a single command with automatic
            git shadow checkpoints:
          </p>
          <CodeBlock
            id="verify-cmd"
            label="Local verification with shadow rollback"
            copiedKey={copiedKey}
            onCopy={onCopy}
            code={`npx railspec verify --spec ./intent.yaml --build-cmd "npm run build" --test-cmd "npm test"
# If an agent run went sideways, restore cleanly:
npx railspec rollback --ref refs/railspec/snapshots/<id>`}
          />
        </div>
      </Section>

      {/* Section 4: FAQ */}
      <Section title="Frequently asked questions">
        <div className="space-y-4">
          {guide.faqs.map((faq) => (
            <div
              key={faq.question}
              className="rounded-xl border border-zinc-800/90 bg-zinc-900/40 p-5"
            >
              <h3 className="text-sm font-semibold text-white">
                {faq.question}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-zinc-400">
                {faq.answer}
              </p>
            </div>
          ))}
        </div>
      </Section>

      {/* CTA & Related Docs */}
      <aside className="rounded-2xl border border-indigo-500/30 bg-indigo-950/20 p-6 sm:p-7">
        <h2 className="text-lg font-bold text-white">
          Lock down your test suite in 60 seconds
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-zinc-300">
          Try the deterministic guardrail simulator in your browser with zero
          install, or dive into the full{" "}
          <InlineCode>drift</InlineCode>, <InlineCode>diff-gate</InlineCode>,
          and <InlineCode>guardrails</InlineCode> documentation.
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          <a
            href="/studio?phase=p3"
            onClick={(e) => {
              if (isPlainLeftClick(e)) {
                e.preventDefault();
                onOpenStudio("p3");
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500 transition"
          >
            <span>Try Guardrail Simulator in Studio</span>
            <span aria-hidden="true">→</span>
          </a>
          <a
            href="/docs/drift-and-diff-gate"
            onClick={(e) => {
              if (isPlainLeftClick(e)) {
                e.preventDefault();
                onOpenDocs("drift-and-diff-gate");
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-zinc-200 hover:border-zinc-600 hover:text-white transition"
          >
            <span>Drift &amp; diff-gate Reference</span>
          </a>
          <a
            href="/docs/guardrails"
            onClick={(e) => {
              if (isPlainLeftClick(e)) {
                e.preventDefault();
                onOpenDocs("guardrails");
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/60 px-4 py-2.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
          >
            <span>Guardrails DSL Reference</span>
          </a>
        </div>
      </aside>
    </article>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-4">
      <h2 className="text-2xl font-bold tracking-tight text-white">{title}</h2>
      {children}
    </section>
  );
}

function InlineCode({ children }: { children: ReactNode }) {
  return (
    <code className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[0.85em] text-indigo-300 border border-zinc-800/80">
      {children}
    </code>
  );
}

function CodeBlock({
  id,
  label,
  code,
  copiedKey,
  onCopy,
}: {
  id: string;
  label: string;
  code: string;
  copiedKey: string | null;
  onCopy: (key: string, text: string) => void;
}) {
  const isCopied = copiedKey === id;
  return (
    <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/80">
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-4 py-2 text-[11px] text-zinc-400">
        <span className="font-mono">{label}</span>
        <button
          type="button"
          onClick={() => onCopy(id, code)}
          className="rounded-md border border-zinc-700/80 bg-zinc-800/80 px-2 py-0.5 font-mono text-[11px] text-zinc-300 hover:border-zinc-600 hover:text-white transition cursor-pointer"
        >
          {isCopied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-zinc-200">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function RailSpecLogo({ className = "w-7 h-7" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect
        width="32"
        height="32"
        rx="8"
        fill="#09090B"
        stroke="#27272A"
        strokeWidth="1.2"
      />
      <path
        d="M8.5 11.5H23.5"
        stroke="#818CF8"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <path
        d="M8.5 20.5H23.5"
        stroke="#6366F1"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <circle cx="13" cy="11.5" r="2.3" fill="#09090B" stroke="#E0E7FF" strokeWidth="1.6" />
      <circle cx="19" cy="20.5" r="2.3" fill="#09090B" stroke="#A5B4FC" strokeWidth="1.6" />
    </svg>
  );
}
