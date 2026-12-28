import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { type StudioPhase } from "../mcp/useMcpAppBridge";
import { version as PACKAGE_VERSION } from "../../package.json";
import {
  DOC_SECTIONS,
  type DocSectionId,
  type DocSectionMeta,
} from "./docsMeta";
import { type GuideSlug } from "./guidesMeta";
import { useHashScroll } from "../hooks/useHashScroll";

const GITHUB_URL = "https://github.com/loopgain-ai/railspec";
const NPM_URL = "https://www.npmjs.com/package/railspec";

interface DocsPageProps {
  section: DocSectionId;
  onSelectSection: (section: DocSectionId) => void;
  onOpenGuides: (slug?: GuideSlug) => void;
  onBackToHome: () => void;
  onOpenStudio: (phase?: StudioPhase) => void;
}

export default function DocsPage({
  section,
  onSelectSection,
  onOpenGuides,
  onBackToHome,
  onOpenStudio,
}: DocsPageProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useHashScroll(section);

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

  const filteredSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return DOC_SECTIONS;
    return DOC_SECTIONS.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.summary.toLowerCase().includes(q) ||
        s.keywords.toLowerCase().includes(q)
    );
  }, [searchQuery]);

  const currentMeta = useMemo(
    () => DOC_SECTIONS.find((s) => s.id === section) ?? DOC_SECTIONS[0],
    [section]
  );

  const currentIndex = DOC_SECTIONS.findIndex((s) => s.id === currentMeta.id);
  const prevSection = currentIndex > 0 ? DOC_SECTIONS[currentIndex - 1] : null;
  const nextSection =
    currentIndex >= 0 && currentIndex < DOC_SECTIONS.length - 1
      ? DOC_SECTIONS[currentIndex + 1]
      : null;

  const groups: DocSectionMeta["group"][] = [
    "Start Here",
    "Core Reference",
    "Verification & Teams",
  ];

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 selection:bg-indigo-500/30 selection:text-indigo-100">
      {/* Top Header */}
      <header className="sticky top-0 z-40 border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 sm:gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
          <div className="flex min-w-0 shrink-0 items-center gap-2 sm:gap-3">
            <a
              href="/"
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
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
            <span className="font-mono text-xs font-medium text-indigo-300">
              Docs
            </span>
            <span className="hidden sm:inline-flex items-center rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[11px] text-indigo-300">
              v{PACKAGE_VERSION}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
            <a
              href="/"
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                  e.preventDefault();
                  onBackToHome();
                }
              }}
              className="hidden sm:inline-flex min-h-9 items-center whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
            >
              Home
            </a>
            <a
              href="/guides"
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                  e.preventDefault();
                  onOpenGuides(undefined);
                }
              }}
              className="inline-flex min-h-9 items-center whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
            >
              Guides
            </a>
            <a
              href={NPM_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden md:inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
            >
              npm
            </a>
            <a
              href={`${GITHUB_URL}/tree/main/docs`}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden sm:inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition"
            >
              GitHub Docs
            </a>
            <a
              href={currentMeta.studioPhase ? `/studio?phase=${currentMeta.studioPhase}` : "/studio"}
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                  e.preventDefault();
                  onOpenStudio(currentMeta.studioPhase);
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

      {/* Mobile Section Selector */}
      <div className="border-b border-zinc-800/80 bg-zinc-950/95 px-4 py-3 lg:hidden">
        <label htmlFor="docs-mobile-select" className="sr-only">
          Choose documentation section
        </label>
        <select
          id="docs-mobile-select"
          value={currentMeta.id}
          onChange={(e) => onSelectSection(e.target.value as DocSectionId)}
          className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
        >
          {DOC_SECTIONS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.group} — {s.shortTitle}
            </option>
          ))}
        </select>
      </div>

      {/* Main Layout */}
      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-8 px-4 py-8 sm:px-6 lg:grid-cols-[260px_minmax(0,1fr)] lg:gap-12 lg:px-8 lg:py-10">
        {/* Left Sidebar */}
        <aside className="hidden lg:block">
          <div className="sticky top-24 space-y-6">
            <div>
              <label htmlFor="docs-search" className="sr-only">
                Filter documentation topics
              </label>
              <input
                id="docs-search"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter docs (e.g. !invokes, diff-gate)..."
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900/80 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <nav aria-label="Documentation sections" className="space-y-6">
              {groups.map((group) => {
                const items = filteredSections.filter((s) => s.group === group);
                if (items.length === 0) return null;
                return (
                  <div key={group}>
                    <div className="mb-2 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                      {group}
                    </div>
                    <ul className="space-y-1">
                      {items.map((item) => {
                        const active = item.id === currentMeta.id;
                        const href =
                          item.id === "overview" ? "/docs" : `/docs/${item.id}`;
                        return (
                          <li key={item.id}>
                            <a
                              href={href}
                              onClick={(e) => {
                                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                                  e.preventDefault();
                                  onSelectSection(item.id);
                                }
                              }}
                              aria-current={active ? "page" : undefined}
                              className={`block w-full rounded-lg px-2.5 py-2 text-left text-sm transition ${
                                active
                                  ? "bg-indigo-500/15 font-medium text-indigo-300 ring-1 ring-inset ring-indigo-500/30"
                                  : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
                              }`}
                            >
                              {item.shortTitle}
                            </a>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
              {filteredSections.length === 0 && (
                <p className="px-2.5 text-xs text-zinc-500">
                  No documentation sections match &ldquo;{searchQuery}&rdquo;.
                </p>
              )}
            </nav>

            <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-3.5 text-xs text-zinc-400">
              <div className="font-medium text-zinc-200">
                Try it interactively
              </div>
              <p className="mt-1 leading-relaxed">
                Open RailSpec Studio in your browser with zero install or API
                key required.
              </p>
              <button
                type="button"
                onClick={() => onOpenStudio(currentMeta.studioPhase)}
                className="mt-2.5 inline-flex items-center gap-1 font-medium text-indigo-400 hover:text-indigo-300 transition cursor-pointer"
              >
                Open Studio →
              </button>
            </div>
          </div>
        </aside>

        {/* Article Content */}
        <main className="min-w-0 max-w-4xl">
          <div className="border-b border-zinc-800/80 pb-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[11px] text-indigo-300">
              {currentMeta.group}
            </div>
            <h1 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
              {currentMeta.title}
            </h1>
            <p className="mt-3 text-base leading-relaxed text-zinc-400">
              {currentMeta.summary}
            </p>
          </div>

          <article className="mt-8 space-y-10 text-sm leading-relaxed text-zinc-300">
            {currentMeta.id === "overview" && (
              <OverviewSection
                copiedKey={copiedKey}
                onCopy={copyText}
                onSelectSection={onSelectSection}
                onOpenStudio={onOpenStudio}
              />
            )}
            {currentMeta.id === "getting-started" && (
              <GettingStartedSection
                copiedKey={copiedKey}
                onCopy={copyText}
                onOpenStudio={onOpenStudio}
              />
            )}
            {currentMeta.id === "intent-yaml" && (
              <IntentYamlSection copiedKey={copiedKey} onCopy={copyText} />
            )}
            {currentMeta.id === "guardrails" && (
              <GuardrailsSection
                copiedKey={copiedKey}
                onCopy={copyText}
                onOpenStudio={onOpenStudio}
              />
            )}
            {currentMeta.id === "cli" && (
              <CliSection copiedKey={copiedKey} onCopy={copyText} />
            )}
            {currentMeta.id === "mcp-and-agents" && (
              <McpSection copiedKey={copiedKey} onCopy={copyText} />
            )}
            {currentMeta.id === "drift-and-diff-gate" && (
              <DriftSection copiedKey={copiedKey} onCopy={copyText} />
            )}
            {currentMeta.id === "packs-waivers-audit" && (
              <PacksWaiversAuditSection
                copiedKey={copiedKey}
                onCopy={copyText}
              />
            )}
          </article>

          {/* Previous / Next Navigation */}
          <nav
            aria-label="Documentation pagination"
            className="mt-14 grid grid-cols-1 gap-3 border-t border-zinc-800/80 pt-6 sm:grid-cols-2"
          >
            {prevSection ? (
              <button
                type="button"
                onClick={() => onSelectSection(prevSection.id)}
                className="flex flex-col items-start rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-4 text-left hover:border-zinc-700 hover:bg-zinc-900/70 transition cursor-pointer"
              >
                <span className="text-[11px] uppercase tracking-wider text-zinc-500">
                  ← Previous
                </span>
                <span className="mt-1 text-sm font-medium text-zinc-100">
                  {prevSection.title}
                </span>
              </button>
            ) : (
              <div />
            )}
            {nextSection ? (
              <button
                type="button"
                onClick={() => onSelectSection(nextSection.id)}
                className="flex flex-col items-end rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-4 text-right hover:border-zinc-700 hover:bg-zinc-900/70 transition cursor-pointer"
              >
                <span className="text-[11px] uppercase tracking-wider text-zinc-500">
                  Next →
                </span>
                <span className="mt-1 text-sm font-medium text-zinc-100">
                  {nextSection.title}
                </span>
              </button>
            ) : (
              <div />
            )}
          </nav>
        </main>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Shared Doc UI Primitives                                                   */
/* -------------------------------------------------------------------------- */

function DocHeading({ children }: { children: ReactNode }) {
  return (
    <h2 className="text-xl font-semibold tracking-tight text-white">
      {children}
    </h2>
  );
}

function DocSubheading({ children }: { children: ReactNode }) {
  return (
    <h3 className="text-base font-semibold tracking-tight text-zinc-100">
      {children}
    </h3>
  );
}

function InlineCode({ children }: { children: ReactNode }) {
  return (
    <code className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[12px] text-indigo-300 ring-1 ring-inset ring-zinc-800">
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
    <div className="overflow-hidden rounded-xl border border-zinc-800/90 bg-zinc-900/60">
      <div className="flex items-center justify-between border-b border-zinc-800/80 bg-zinc-900/90 px-3.5 py-2">
        <span className="font-mono text-[11px] text-zinc-400">{label}</span>
        <button
          type="button"
          onClick={() => onCopy(id, code)}
          className="rounded-md border border-zinc-700/80 bg-zinc-950/70 px-2.5 py-1 font-mono text-[11px] text-zinc-300 hover:border-zinc-600 hover:text-white transition cursor-pointer"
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

function Callout({
  tone = "indigo",
  title,
  children,
}: {
  tone?: "indigo" | "emerald" | "amber";
  title: string;
  children: ReactNode;
}) {
  const styles = {
    indigo: "border-indigo-500/30 bg-indigo-500/10 text-indigo-200",
    emerald: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200",
    amber: "border-amber-500/30 bg-amber-500/10 text-amber-200",
  }[tone];
  return (
    <div className={`rounded-xl border p-4 text-xs leading-relaxed ${styles}`}>
      <div className="font-semibold">{title}</div>
      <div className="mt-1 opacity-90">{children}</div>
    </div>
  );
}

function DocTable({
  headers,
  rows,
}: {
  headers: string[];
  rows: ReactNode[][];
}) {
  return (
    <div className="overflow-x-auto rounded-xl border border-zinc-800/90 bg-zinc-900/30">
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-zinc-800/90 bg-zinc-900/80 text-zinc-400">
            {headers.map((h) => (
              <th key={h} className="px-3.5 py-2.5 font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-800/70">
          {rows.map((row, idx) => (
            <tr key={idx} className="align-top hover:bg-zinc-900/40">
              {row.map((cell, cIdx) => (
                <td key={cIdx} className="px-3.5 py-2.5 text-zinc-300">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Section 1: Overview                                                        */
/* -------------------------------------------------------------------------- */

function OverviewSection({
  copiedKey,
  onCopy,
  onSelectSection,
  onOpenStudio,
}: {
  copiedKey: string | null;
  onCopy: (k: string, t: string) => void;
  onSelectSection: (s: DocSectionId) => void;
  onOpenStudio: (phase?: StudioPhase) => void;
}) {
  return (
    <>
      <section className="space-y-4">
        <DocHeading>Why RailSpec?</DocHeading>
        <p>
          Prompt instruction files like <InlineCode>AGENTS.md</InlineCode>,{" "}
          <InlineCode>CLAUDE.md</InlineCode>, and{" "}
          <InlineCode>.cursorrules</InlineCode> are advisory — as context grows,
          coding agents forget rules, misinterpret fuzzy domain terms, or skip
          edge cases. RailSpec turns natural-language requirements into an{" "}
          <strong className="text-white">executable contract</strong> backed by
          one diffable, Zod-validated <InlineCode>intent.yaml</InlineCode> file.
        </p>
        <DocTable
          headers={["Phase", "Component", "Problem Solved", "IR Block / Action"]}
          rows={[
            [
              <span className="font-mono text-indigo-300">Phase 1</span>,
              <strong className="text-zinc-100">Typed NL Linter</strong>,
              'Maps fuzzy words ("active users", "almost over") to real workspace schemas and code symbols.',
              <InlineCode>intent + bindings[]</InlineCode>,
            ],
            [
              <span className="font-mono text-indigo-300">Phase 2</span>,
              <strong className="text-zinc-100">Counterexample Engine</strong>,
              "Surfaces concrete edge cases before implementation and compiles runnable Vitest or pytest suites.",
              <InlineCode>assertions[]</InlineCode>,
            ],
            [
              <span className="font-mono text-indigo-300">Phase 3</span>,
              <strong className="text-zinc-100">
                Deterministic Guardrail Runtime
              </strong>,
              "Blocks rule-breaking shell, file, or MCP tool calls locally in pure TypeScript (no eval, no LLM).",
              <InlineCode>invariants[]</InlineCode>,
            ],
            [
              <span className="font-mono text-indigo-300">Phase 4</span>,
              <strong className="text-zinc-100">
                Bidirectional Spatial Canvas
              </strong>,
              "Visualizes complex contracts as an interactive node graph with drift highlights and Plain-English Review Mode.",
              <InlineCode>layout.nodes[]</InlineCode>,
            ],
            [
              <span className="font-mono text-indigo-300">Phase 5</span>,
              <strong className="text-zinc-100">
                Compilers, diff-gate &amp; Drift
              </strong>,
              "Prevents test tampering, flags stale schema refs or weakened invariants in PRs, and exports CI artifacts.",
              <InlineCode>railspec compile | drift | diff-gate</InlineCode>,
            ],
          ]}
        />
      </section>

      <section className="space-y-4">
        <DocHeading>Zero External API Key Inside Coding Agents</DocHeading>
        <p>
          When running RailSpec inside <strong className="text-white">Antigravity</strong>,{" "}
          <strong className="text-white">Claude Code / Claude Desktop</strong>,{" "}
          <strong className="text-white">OpenAI Codex</strong>, or{" "}
          <strong className="text-white">Grok Build / Cursor</strong>, your
          coding agent <em>is</em> the LLM. It reads your real workspace schemas,
          pushes highlighted ambiguities and edge cases to the Studio side pane,
          persists bindings and assertions via MCP tools, and runs deterministic
          guardrails and drift checks locally — with zero external{" "}
          <InlineCode>LLM_API_KEY</InlineCode> required.
        </p>
      </section>

      <section className="space-y-4">
        <DocHeading>Repo-Level vs. Per-Feature Specs</DocHeading>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/40 p-4">
            <div className="font-mono text-xs font-semibold text-indigo-300">
              ./intent.yaml (Repo-Level)
            </div>
            <p className="mt-2 text-xs text-zinc-400">
              Holds ongoing safety guardrails (blocking force pushes,{" "}
              <InlineCode>.env</InlineCode> edits, destructive shell commands)
              and core domain bindings. Claude Code and Antigravity{" "}
              <InlineCode>PreToolUse</InlineCode> hooks auto-load root{" "}
              <InlineCode>intent.yaml</InlineCode> on every agent tool call.
              Codex and Cursor enforce the same root spec through MCP, the
              upstream MCP proxy, and CI{" "}
              <InlineCode>railspec diff-gate</InlineCode>.
            </p>
          </div>
          <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/40 p-4">
            <div className="font-mono text-xs font-semibold text-emerald-300">
              ./specs/&lt;feature&gt;.intent.yaml (Per-Feature)
            </div>
            <p className="mt-2 text-xs text-zinc-400">
              Scopes a single feature&apos;s intent, schema bindings,{" "}
              <InlineCode>entrypoint</InlineCode>, and{" "}
              <InlineCode>assertions[]</InlineCode>. Keeps specs compact and
              auditable while <InlineCode>railspec drift --all</InlineCode>{" "}
              checks every spec in CI.
            </p>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <DocHeading>Quick Taste of intent.yaml</DocHeading>
        <CodeBlock
          id="overview-yaml"
          label="intent.yaml"
          copiedKey={copiedKey}
          onCopy={onCopy}
          code={`version: "0.1"
id: "trial-expiry-notifier"
intent:
  raw: "Notify active users when their trial is almost over."
bindings:
  - id: "bind-2"
    phrase: "active users"
    start: 7
    end: 19
    type: "query_filter"
    schema_ref: "db.users.last_login_at"
    definition: "last_login_at >= NOW() - INTERVAL '7 days' AND status = 'trial'"
assertions:
  - id: "edge-01"
    scenario: "User already upgraded to a paid plan"
    input: { status: "active_paid", last_login_at: "-2h", trial_ends_at: "+24h" }
    expected: { action: "skip", reason: "already_paid" }
invariants:
  - id: "inv-01"
    rule: "batch_size <= 500"
    tools: ["email.send_template"]
    on_violation: "halt_and_alert"
  - id: "inv-02"
    rule: "command !invokes 'git push --force'"
    tools: ["shell"]
    on_violation: "block_call"`}
        />
        <div className="flex flex-wrap gap-3 pt-1">
          <button
            type="button"
            onClick={() => onSelectSection("getting-started")}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 transition cursor-pointer"
          >
            Get Started in 60 Seconds →
          </button>
          <button
            type="button"
            onClick={() => onOpenStudio("p1")}
            className="rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-600 hover:text-white transition cursor-pointer"
          >
            Try in Interactive Studio
          </button>
        </div>
      </section>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Section 2: Getting Started                                                 */
/* -------------------------------------------------------------------------- */

function GettingStartedSection({
  copiedKey,
  onCopy,
  onOpenStudio,
}: {
  copiedKey: string | null;
  onCopy: (k: string, t: string) => void;
  onOpenStudio: (phase?: StudioPhase) => void;
}) {
  return (
    <>
      <section className="space-y-4">
        <DocHeading>1. Prerequisites &amp; CLI Quick Start</DocHeading>
        <p>
          RailSpec requires <strong className="text-white">Node.js ≥ 20</strong>
          . It is published on npm as <InlineCode>railspec</InlineCode> with
          both the <InlineCode>railspec</InlineCode> CLI and{" "}
          <InlineCode>railspec-mcp</InlineCode> server included.
        </p>
        <CodeBlock
          id="gs-cli"
          label="Terminal"
          copiedKey={copiedKey}
          onCopy={onCopy}
          code={`# Scaffold an intent.yaml in your repository
npx railspec init

# Validate schema, check drift, and run anti-tampering diff-gate
npx railspec validate --spec ./intent.yaml
npx railspec drift --spec ./intent.yaml
npx railspec diff-gate --spec ./intent.yaml

# Compile runnable Vitest or pytest suites from locked assertions[]
npx railspec compile --spec ./intent.yaml --format vitest --out ./tests/trial.test.ts
npx railspec compile --spec ./intent.yaml --format pytest --out ./tests/test_trial.py`}
        />
      </section>

      <section className="space-y-4">
        <DocHeading>2. Connect Your AI Coding Agent</DocHeading>
        <p>
          Run one setup command to wire MCP tools, rules, and the portable
          RailSpec skill into your agent. Claude Code and Antigravity also
          install native <InlineCode>PreToolUse</InlineCode> guardrail hooks.
          Codex and Cursor rely on MCP, the upstream MCP proxy, and CI{" "}
          <InlineCode>railspec diff-gate</InlineCode>:
        </p>
        <CodeBlock
          id="gs-agents"
          label="Agent Setup Commands"
          copiedKey={copiedKey}
          onCopy={onCopy}
          code={`# Antigravity (embedded MCP App Studio + PreToolUse hook + rules & skill)
npx railspec setup antigravity --install ~/.gemini/config/plugins/railspec

# Claude Code (per-repo PreToolUse hook + MCP + skill)
npx railspec setup claude --install /path/to/your/repo

# Claude Desktop (global claude_desktop_config.json + native MCP App panel)
npx railspec setup claude-desktop --install

# OpenAI Codex (MCP server + skill; no native PreToolUse file hook)
npx railspec setup codex --install /path/to/your/repo

# Grok Build / Cursor (MCP server + rules; no native PreToolUse file hook)
npx railspec setup grok --install /path/to/your/repo
npx railspec setup cursor --install /path/to/your/repo`}
        />
        <Callout tone="emerald" title="Claude Code Marketplace Shortcut">
          In Claude Code or Claude Desktop, you can also install directly from
          the plugin marketplace with{" "}
          <InlineCode>/plugin marketplace add loopgain-ai/railspec</InlineCode>{" "}
          followed by <InlineCode>/plugin install railspec@railspec</InlineCode>.
        </Callout>
      </section>

      <section className="space-y-4">
        <DocHeading>3. Open RailSpec Studio</DocHeading>
        <p>You can use the visual Studio in three ways:</p>
        <ul className="list-disc space-y-2 pl-5 text-zinc-300">
          <li>
            <strong className="text-white">Embedded side pane:</strong> Inside
            Antigravity, Claude Desktop, Codex Desktop, or Cursor, ask your
            agent to open RailSpec Studio (it calls{" "}
            <InlineCode>intent_open_studio</InlineCode>).
          </li>
          <li>
            <strong className="text-white">
              Local browser alongside terminal CLIs:
            </strong>{" "}
            Run <InlineCode>npx railspec studio --spec ./intent.yaml</InlineCode>{" "}
            to start a localhost-only (<InlineCode>127.0.0.1</InlineCode>),
            token-authenticated Studio live-synced with disk.
          </li>
          <li>
            <strong className="text-white">Hosted Offline Demo Mode:</strong>{" "}
            <button
              type="button"
              onClick={() => onOpenStudio("p1")}
              className="text-indigo-400 underline hover:text-indigo-300 cursor-pointer"
            >
              Open railspec.dev/studio
            </button>{" "}
            with zero install and no sign-in required.
          </li>
        </ul>
      </section>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Section 3: intent.yaml Schema Reference                                    */
/* -------------------------------------------------------------------------- */

function IntentYamlSection({
  copiedKey,
  onCopy,
}: {
  copiedKey: string | null;
  onCopy: (k: string, t: string) => void;
}) {
  return (
    <>
      <section className="space-y-4">
        <DocHeading>Top-Level Fields</DocHeading>
        <p>
          Validated strictly with Zod v4 in{" "}
          <InlineCode>src/ir/schema.ts</InlineCode>. Both IR{" "}
          <InlineCode>0.1</InlineCode> and <InlineCode>0.2</InlineCode> are
          supported.
        </p>
        <DocTable
          headers={["Field", "Type", "Required", "Description"]}
          rows={[
            [
              <InlineCode>version</InlineCode>,
              <InlineCode>&quot;0.1&quot; | &quot;0.2&quot;</InlineCode>,
              "Yes",
              "IR schema version. Use 0.2 for packs, extends, or approval configs.",
            ],
            [
              <InlineCode>kind</InlineCode>,
              <InlineCode>&quot;spec&quot; | &quot;pack&quot;</InlineCode>,
              "No",
              'Defaults to "spec". Use "pack" for reusable baseline packs imported via extends.',
            ],
            [
              <InlineCode>id</InlineCode>,
              <InlineCode>string</InlineCode>,
              "Yes",
              "Alphanumeric ID (max 64 chars, e.g. trial-expiry-notifier). Packs also support @org/pack-name.",
            ],
            [
              <InlineCode>description</InlineCode>,
              <InlineCode>string</InlineCode>,
              "No",
              "Optional human-readable summary (max 1,000 chars).",
            ],
            [
              <InlineCode>extends</InlineCode>,
              <InlineCode>string[]</InlineCode>,
              "No",
              "Up to 20 local paths or registry pack references (@org/pack@^1.0.0).",
            ],
            [
              <InlineCode>intent</InlineCode>,
              <InlineCode>object</InlineCode>,
              'For "spec"',
              "Contains raw (max 8,000 chars), optional schema_context (max 32,000 chars), and optional entrypoint.",
            ],
            [
              <InlineCode>bindings</InlineCode>,
              <InlineCode>Binding[]</InlineCode>,
              "Default []",
              "Phase 1 typed phrase-to-schema mappings (max 200).",
            ],
            [
              <InlineCode>assertions</InlineCode>,
              <InlineCode>Assertion[]</InlineCode>,
              "Default []",
              "Phase 2 concrete edge-case input/expected pairs (max 200).",
            ],
            [
              <InlineCode>invariants</InlineCode>,
              <InlineCode>Invariant[]</InlineCode>,
              "Default []",
              "Phase 3 deterministic runtime guardrails (max 200).",
            ],
            [
              <InlineCode>overrides</InlineCode>,
              <InlineCode>Override[]</InlineCode>,
              "No",
              "Audited replace/disable entries for inherited pack rules (max 100).",
            ],
            [
              <InlineCode>layout</InlineCode>,
              <InlineCode>{`{ nodes: LayoutNode[] }`}</InlineCode>,
              "No",
              "Phase 4 Spatial Canvas coordinates (id, x, y, max 500).",
            ],
          ]}
        />
      </section>

      <section className="space-y-4">
        <DocHeading>intent.entrypoint (Zero-Edit Test Imports)</DocHeading>
        <p>
          Adding <InlineCode>intent.entrypoint</InlineCode> lets{" "}
          <InlineCode>railspec compile</InlineCode> emit runnable Vitest or
          pytest imports directly wired to your implementation function — and
          lets <InlineCode>diff-gate</InlineCode> prevent agents from mocking
          out the function under test.
        </p>
        <CodeBlock
          id="schema-entrypoint"
          label="intent.yaml"
          copiedKey={copiedKey}
          onCopy={onCopy}
          code={`intent:
  raw: "Notify active users when their trial is almost over."
  entrypoint:
    module: "./src/trial-notifier"   # safe relative path or package specifier (no '..' or leading '/')
    function: "evaluateTrialNotification"`}
        />
      </section>

      <section className="space-y-4">
        <DocHeading>bindings[] — Phase 1 Typed Bindings</DocHeading>
        <DocTable
          headers={["Field", "Type", "Description"]}
          rows={[
            [
              <InlineCode>id</InlineCode>,
              <InlineCode>string</InlineCode>,
              "Unique binding identifier (e.g. bind-1).",
            ],
            [
              <InlineCode>phrase</InlineCode>,
              <InlineCode>string</InlineCode>,
              "Exact substring from intent.raw.",
            ],
            [
              <InlineCode>start / end</InlineCode>,
              <InlineCode>number</InlineCode>,
              '0-based character offsets in intent.raw (required for kind: "spec"). Auto-reconciled by drift --fix.',
            ],
            [
              <InlineCode>type</InlineCode>,
              <InlineCode>enum</InlineCode>,
              "query_filter | threshold | action | entity | custom",
            ],
            [
              <InlineCode>schema_ref</InlineCode>,
              <InlineCode>string?</InlineCode>,
              "DB column (db.users.last_login_at), code symbol (src/users.ts#isActive), or tool name.",
            ],
            [
              <InlineCode>definition</InlineCode>,
              <InlineCode>string</InlineCode>,
              "Exact predicate, SQL filter, formula, or behavioral contract.",
            ],
          ]}
        />
        <Callout tone="indigo" title="On-Disk Code Symbol Verification">
          When <InlineCode>schema_ref</InlineCode> uses the{" "}
          <InlineCode>path/to/file.ts#SymbolName</InlineCode> format (supports{" "}
          <InlineCode>.ts</InlineCode>, <InlineCode>.py</InlineCode>,{" "}
          <InlineCode>.sql</InlineCode>, <InlineCode>.prisma</InlineCode>,{" "}
          <InlineCode>.go</InlineCode>, <InlineCode>.rs</InlineCode>, etc.),{" "}
          <InlineCode>railspec drift</InlineCode> reads the file on disk and
          alerts you if the file is moved or the symbol is renamed.
        </Callout>
      </section>

      <section className="space-y-4">
        <DocHeading>assertions[] — Phase 2 Edge Cases</DocHeading>
        <CodeBlock
          id="schema-assertions"
          label="intent.yaml"
          copiedKey={copiedKey}
          onCopy={onCopy}
          code={`assertions:
  - id: "edge-01"
    scenario: "User already upgraded to a paid plan"
    binding_id: "bind-2"   # optional link to bindings[].id
    input:
      status: "active_paid"
      last_login_at: "-2h"
      trial_ends_at: "+24h"
    expected:
      action: "skip"
      reason: "already_paid"`}
        />
      </section>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Section 4: Deterministic Guardrails                                        */
/* -------------------------------------------------------------------------- */

function GuardrailsSection({
  copiedKey,
  onCopy,
  onOpenStudio,
}: {
  copiedKey: string | null;
  onCopy: (k: string, t: string) => void;
  onOpenStudio: (phase?: StudioPhase) => void;
}) {
  return (
    <>
      <section className="space-y-4">
        <DocHeading>Rule Grammar &amp; 16 Operators</DocHeading>
        <p>
          Every <InlineCode>rule</InlineCode> (and optional{" "}
          <InlineCode>when</InlineCode> precondition) is parsed without{" "}
          <InlineCode>eval</InlineCode> in{" "}
          <InlineCode>src/runtime/guardrail.ts</InlineCode> using the grammar{" "}
          <InlineCode>&lt;field&gt; &lt;operator&gt; &lt;literal&gt;</InlineCode>
          . Fields support dot-paths (<InlineCode>user.role</InlineCode>) with
          prototype-pollution protection (<InlineCode>__proto__</InlineCode>,{" "}
          <InlineCode>constructor</InlineCode>,{" "}
          <InlineCode>prototype</InlineCode> are blocked).
        </p>
        <DocTable
          headers={["Category", "Operators", "Notes"]}
          rows={[
            [
              "Numeric",
              <InlineCode>&lt;=, &gt;=, &lt;, &gt;</InlineCode>,
              "Strict finite number comparison (accepts numeric strings, rejects NaN/Infinity).",
            ],
            [
              "Equality",
              <InlineCode>==, !=</InlineCode>,
              "Exact typed equality across numbers, booleans, and strings.",
            ],
            [
              "Substring",
              <InlineCode>contains, !contains</InlineCode>,
              "Case-sensitive substring match on string fields.",
            ],
            [
              "Prefix / Suffix",
              <InlineCode>startsWith, !startsWith, endsWith, !endsWith</InlineCode>,
              "Ideal for protecting paths like path !endsWith '.env'.",
            ],
            [
              "Token-Aware Shell",
              <InlineCode>invokes, !invokes</InlineCode>,
              "Splits shell chains (&&, ||, ;, |), strips wrappers (sudo, env, nohup, time, command, exec), and ignores quoted args in grep/echo/commit messages.",
            ],
            [
              "Bounded Regex",
              <InlineCode>matches, !matches</InlineCode>,
              "ReDoS-guarded regex matching (rejects nested quantifiers).",
            ],
          ]}
        />
      </section>

      <section className="space-y-4">
        <DocHeading>Token-Aware !invokes vs. !contains</DocHeading>
        <p>
          Always prefer <InlineCode>!invokes</InlineCode> for shell commands so
          read-only inspections never trigger false positives:
        </p>
        <CodeBlock
          id="guard-invokes"
          label="intent.yaml"
          copiedKey={copiedKey}
          onCopy={onCopy}
          code={`invariants:
  - id: "no-force-push"
    rule: "command !invokes 'git push --force'"
    tools: ["shell"]
    on_violation: "block_call"

# Results:
#   "git push --force origin main"         -> BLOCKED
#   "sudo git push --force"                -> BLOCKED
#   "npm test && git push --force"         -> BLOCKED
#   "grep 'git push --force' README.md"    -> ALLOWED
#   "git commit -m 'block git push --force'" -> ALLOWED`}
        />
      </section>

      <section className="space-y-4">
        <DocHeading>Portable Canonical Tool Groups</DocHeading>
        <p>
          Use canonical group names in <InlineCode>tools[]</InlineCode> so a
          single <InlineCode>intent.yaml</InlineCode> works seamlessly across
          every coding agent:
        </p>
        <DocTable
          headers={["Canonical Group", "Normalized Tool Names"]}
          rows={[
            [
              <InlineCode>shell</InlineCode>,
              "shell, run_command, bash, exec_command, terminal",
            ],
            [
              <InlineCode>file_write</InlineCode>,
              "file_write, write_file, edit_file, write, edit, multiedit, notebookedit, apply_patch, create_file",
            ],
            [
              <InlineCode>file_read</InlineCode>,
              "file_read, read_file, read, view_file",
            ],
          ]}
        />
      </section>

      <section className="space-y-4">
        <DocHeading>Conditional when, required &amp; Severity</DocHeading>
        <DocTable
          headers={["on_violation", "Severity", "Runtime Behavior"]}
          rows={[
            [
              <InlineCode>block_call</InlineCode>,
              "1",
              "Deterministically blocks the tool call and returns the violated invariant ID and reason.",
            ],
            [
              <InlineCode>require_approval</InlineCode>,
              "2",
              "Requires human approval (force_ask) or a valid Ed25519-signed waiver token.",
            ],
            [
              <InlineCode>halt_and_alert</InlineCode>,
              "3 (highest)",
              "Hard-stops the call and logs a high-severity alert. Wins when multiple invariants fail at once.",
            ],
          ]}
        />
        <div className="pt-1">
          <button
            type="button"
            onClick={() => onOpenStudio("p3")}
            className="rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-4 py-2 text-xs font-medium text-indigo-300 hover:bg-indigo-500/20 transition cursor-pointer"
          >
            Test payloads in the Studio Guardrail Simulator →
          </button>
        </div>
      </section>

      <section className="space-y-4">
        <DocHeading>Enforcement by Agent</DocHeading>
        <p>
          Native <InlineCode>PreToolUse</InlineCode> file hooks run on Claude
          Code and Antigravity. OpenAI Codex and Cursor do not expose native{" "}
          <InlineCode>PreToolUse</InlineCode> file hooks; they rely on the
          RailSpec MCP server, the upstream MCP proxy (
          <InlineCode>railspec mcp -- &lt;upstream&gt;</InlineCode>), and CI{" "}
          <InlineCode>railspec diff-gate</InlineCode>.
        </p>
        <DocTable
          headers={["Agent", "Native PreToolUse hook", "Runtime enforcement"]}
          rows={[
            [
              "Antigravity",
              "Yes",
              "PreToolUse hook + MCP server",
            ],
            [
              "Claude Code",
              "Yes",
              "PreToolUse hook + MCP server",
            ],
            [
              "OpenAI Codex",
              "No",
              "MCP server, upstream MCP proxy, and CI railspec diff-gate",
            ],
            [
              "Grok Build / Cursor",
              "No",
              "MCP server, upstream MCP proxy, and CI railspec diff-gate",
            ],
          ]}
        />
      </section>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Section 5: CLI Command Reference                                           */
/* -------------------------------------------------------------------------- */

function CliSection({
  copiedKey,
  onCopy,
}: {
  copiedKey: string | null;
  onCopy: (k: string, t: string) => void;
}) {
  return (
    <>
      <section className="space-y-4">
        <DocHeading>Core Authoring &amp; Compilation</DocHeading>
        <DocTable
          headers={["Command", "Purpose"]}
          rows={[
            [
              <InlineCode>
                railspec init [--template trial-expiry-notifier|refund-approval]
                [--out intent.yaml]
              </InlineCode>,
              "Create a starter intent.yaml in the current directory.",
            ],
            [
              <InlineCode>railspec validate [--spec intent.yaml] [--all]</InlineCode>,
              "Zod-validate one spec or all specs under root + specs/.",
            ],
            [
              <InlineCode>
                railspec compile [--spec intent.yaml] [--format
                yaml|md|vitest|pytest] [--out &lt;file&gt;]
              </InlineCode>,
              "Compile intent.yaml to clean YAML, Agent Markdown, Vitest, or pytest.",
            ],
            [
              <InlineCode>railspec status [--spec intent.yaml] [--json]</InlineCode>,
              "Inspect active spec, pack resolution status, and auth state.",
            ],
            [
              <InlineCode>
                railspec studio [--spec intent.yaml] [--port &lt;port&gt;]
                [--no-open]
              </InlineCode>,
              "Start the localhost-only, token-authenticated Studio live-synced with disk.",
            ],
          ]}
        />
      </section>

      <section className="space-y-4">
        <DocHeading>Guardrails, Drift, diff-gate &amp; Verification</DocHeading>
        <DocTable
          headers={["Command", "Purpose"]}
          rows={[
            [
              <InlineCode>
                railspec guard [--spec intent.yaml] --tool &lt;name&gt;
                [--payload &apos;&lt;json&gt;&apos;]
              </InlineCode>,
              "Deterministically evaluate a single tool call against invariants[].",
            ],
            [
              <InlineCode>
                railspec hook [--spec intent.yaml] [--format
                auto|antigravity|claude|raw] [--mode off|shadow|enforce]
              </InlineCode>,
              "PreToolUse stdin/stdout guardrail hook used by agent integrations.",
            ],
            [
              <InlineCode>
                railspec drift [--spec intent.yaml] [--all] [--base
                &lt;ref&gt;] [--strict] [--tests &lt;file&gt;] [--schema
                &lt;file&gt;] [--fix] [--report [file]]
              </InlineCode>,
              "Run Tier 1 structural drift checks and PR weakening detection.",
            ],
            [
              <InlineCode>
                railspec diff-gate [--spec intent.yaml] [--base &lt;ref&gt;]
                [--tests &lt;file&gt;] [--json]
              </InlineCode>,
              "Reject test tampering (.skip, @ts-ignore, entrypoint mocking, weakened invariants) in git diffs.",
            ],
            [
              <InlineCode>
                railspec verify [--spec intent.yaml] [--build-cmd &lt;cmd&gt;]
                [--test-cmd &lt;cmd&gt;] [--no-checkpoint] [--json]
              </InlineCode>,
              "Run build + tests + diff-gate + drift with optional git shadow checkpoints.",
            ],
            [
              <InlineCode>
                railspec rollback --ref &lt;refs/railspec/snapshots/...&gt;
              </InlineCode>,
              "Restore the workspace to a recorded shadow checkpoint.",
            ],
          ]}
        />
      </section>

      <section className="space-y-4">
        <DocHeading>Packs, Waivers, Audit &amp; Setup</DocHeading>
        <DocTable
          headers={["Command", "Purpose"]}
          rows={[
            [
              <InlineCode>
                railspec resolve [--spec intent.yaml] [--format json|yaml]
              </InlineCode>,
              "Resolve extends: packs and overrides[] into the effective IntentGraph.",
            ],
            [
              <InlineCode>
                railspec use &lt;pack-or-path&gt; [--spec intent.yaml] [--vendor]
              </InlineCode>,
              "Add a pack to extends: and lock its SHA-256 digest in intent.lock.yaml.",
            ],
            [
              <InlineCode>
                railspec sync [--spec intent.yaml] [--vendor] [--registry
                https://...]
              </InlineCode>,
              "Sync registry packs and verify integrity digests.",
            ],
            [
              <InlineCode>
                railspec publish &lt;pack.intent.yaml&gt; --version
                &lt;semver&gt;
              </InlineCode>,
              "Publish a kind: pack file to a registry.",
            ],
            [
              <InlineCode>
                railspec waiver &lt;list|revoke &lt;waiver-id&gt;&gt;
              </InlineCode>,
              "List active Ed25519 approval waivers or revoke one locally.",
            ],
            [
              <InlineCode>
                railspec audit &lt;tail|preview|flush&gt; [--limit 20]
              </InlineCode>,
              "Inspect redacted local guardrail decisions or flush to a team endpoint.",
            ],
            [
              <InlineCode>
                railspec mcp [--spec intent.yaml] [--enforce-only] [--
                &lt;upstream-cmd&gt; ...]
              </InlineCode>,
              "Start the railspec-mcp stdio server or wrap an upstream MCP server.",
            ],
            [
              <InlineCode>
                railspec setup
                &lt;antigravity|claude|claude-desktop|codex|cursor|grok&gt;
              </InlineCode>,
              "Install MCP config, rules, and skills. Native PreToolUse hooks are installed for Claude Code and Antigravity; Codex and Cursor use MCP, the upstream proxy, and CI diff-gate.",
            ],
          ]}
        />
        <CodeBlock
          id="cli-guard-example"
          label="Example: Test a Guardrail Locally"
          copiedKey={copiedKey}
          onCopy={onCopy}
          code={`npx railspec guard --spec ./intent.yaml \\
  --tool email.send_template \\
  --payload '{"batch_size": 650}'`}
        />
      </section>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Section 6: MCP Server & Upstream Proxy                                     */
/* -------------------------------------------------------------------------- */

function McpSection({
  copiedKey,
  onCopy,
}: {
  copiedKey: string | null;
  onCopy: (k: string, t: string) => void;
}) {
  return (
    <>
      <section className="space-y-4">
        <DocHeading>The railspec-mcp Server (13 Tools)</DocHeading>
        <p>
          Published on the Official MCP Registry as{" "}
          <InlineCode>io.github.loopgain-ai/railspec</InlineCode>. It exposes 13
          tools plus the embedded MCP App Studio UI so AI coding agents can
          author, verify, and enforce <InlineCode>intent.yaml</InlineCode>{" "}
          natively:
        </p>
        <DocTable
          headers={["MCP Tool", "Role"]}
          rows={[
            [
              <InlineCode>intent_open_studio</InlineCode>,
              "Open the embedded Studio side pane and push Phase 1 issues, Phase 2 counterexamples, Phase 3 suggested invariants, or Phase 5 audit results.",
            ],
            [
              <InlineCode>intent_list_specs</InlineCode>,
              "Discover root intent.yaml and specs/*.intent.yaml in workspaceRoot.",
            ],
            [
              <InlineCode>intent_read</InlineCode>,
              "Read and validate intent.yaml along with resolved pack metadata.",
            ],
            [
              <InlineCode>intent_write</InlineCode>,
              "Persist a full validated IntentGraph to specPath.",
            ],
            [
              <InlineCode>intent_apply_binding</InlineCode>,
              "Persist a Phase 1 typed binding to bindings[].",
            ],
            [
              <InlineCode>intent_lock_assertion</InlineCode>,
              "Persist a Phase 2 edge-case assertion to assertions[].",
            ],
            [
              <InlineCode>intent_add_invariant</InlineCode>,
              "Persist a Phase 3 deterministic guardrail to invariants[].",
            ],
            [
              <InlineCode>intent_compile</InlineCode>,
              "Compile intent.yaml to yaml, md, vitest, or pytest.",
            ],
            [
              <InlineCode>intent_check_drift</InlineCode>,
              "Run Tier 1 deterministic drift checks and return the Tier 2 semantic review checklist.",
            ],
            [
              <InlineCode>guardrail_evaluate_tool_call</InlineCode>,
              "Evaluate invariants[] deterministically against a { tool, payload } call.",
            ],
            [
              <InlineCode>guardrail_list_invariants</InlineCode>,
              "List all active invariants (including inherited pack rules).",
            ],
            [
              <InlineCode>guardrail_reload_spec</InlineCode>,
              "Reload intent.yaml from disk after external edits.",
            ],
            [
              <InlineCode>guardrail_get_audit_log</InlineCode>,
              "Inspect recent redacted guardrail decisions in the current session.",
            ],
          ]}
        />
      </section>

      <section className="space-y-4">
        <DocHeading>Transparent Upstream MCP Guardrail Proxy</DocHeading>
        <p>
          Wrap <em>any</em> existing stdio MCP server (Postgres, Stripe, GitHub,
          Slack, etc.) with RailSpec to enforce <InlineCode>invariants[]</InlineCode>{" "}
          on every upstream <InlineCode>tools/call</InlineCode> before it
          executes:
        </p>
        <CodeBlock
          id="mcp-proxy"
          label="Wrapping an Upstream MCP Server"
          copiedKey={copiedKey}
          onCopy={onCopy}
          code={`# Expose both RailSpec authoring tools and guarded upstream tools
npx railspec mcp --spec ./intent.yaml -- npx -y @modelcontextprotocol/server-postgres "$DATABASE_URL"

# Enforce-only mode: expose ONLY the upstream tools while still enforcing invariants[]
npx railspec mcp --spec ./intent.yaml --enforce-only -- npx -y @modelcontextprotocol/server-postgres "$DATABASE_URL"`}
        />
      </section>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Section 7: Drift, Compilation & diff-gate                                  */
/* -------------------------------------------------------------------------- */

function DriftSection({
  copiedKey,
  onCopy,
}: {
  copiedKey: string | null;
  onCopy: (k: string, t: string) => void;
}) {
  return (
    <>
      <section className="space-y-4">
        <DocHeading>Test Compilation &amp; Provenance Headers</DocHeading>
        <p>
          Compiled Vitest (<InlineCode>.test.ts</InlineCode>) and pytest (
          <InlineCode>test_*.py</InlineCode>) suites include a{" "}
          <InlineCode>@railspec-generated</InlineCode> provenance header with
          the SHA-256 hash of <InlineCode>assertions[]</InlineCode>.{" "}
          On Claude Code and Antigravity, native{" "}
          <InlineCode>PreToolUse</InlineCode> hooks block direct agent edits to
          generated test files so every test change must go through{" "}
          <InlineCode>intent.yaml</InlineCode>. On Codex and Cursor,{" "}
          <InlineCode>railspec diff-gate</InlineCode> rejects those edits in CI.
        </p>
      </section>

      <section className="space-y-4">
        <DocHeading>Tier 1 vs. Tier 2 Contract Drift</DocHeading>
        <DocSubheading>Tier 1 — Deterministic Structural Checks</DocSubheading>
        <ul className="list-disc space-y-1.5 pl-5 text-zinc-300">
          <li>
            <strong className="text-zinc-100">Binding offset drift:</strong>{" "}
            Catches stale <InlineCode>start</InlineCode>/<InlineCode>end</InlineCode>{" "}
            offsets after editing <InlineCode>intent.raw</InlineCode> (auto-fixed
            with <InlineCode>--fix</InlineCode>).
          </li>
          <li>
            <strong className="text-zinc-100">Schema &amp; symbol drift:</strong>{" "}
            Checks <InlineCode>schema_ref</InlineCode> tokens against{" "}
            <InlineCode>schema_context</InlineCode> and verifies{" "}
            <InlineCode>file#Symbol</InlineCode> references directly on disk.
          </li>
          <li>
            <strong className="text-zinc-100">Test coverage drift:</strong>{" "}
            Verifies every locked <InlineCode>assertions[].id</InlineCode> exists
            in the compiled test file.
          </li>
          <li>
            <strong className="text-zinc-100">PR weakening drift:</strong> With{" "}
            <InlineCode>--base origin/main</InlineCode>, flags removed
            invariants, loosened thresholds, or downgraded{" "}
            <InlineCode>on_violation</InlineCode> severities.
          </li>
        </ul>

        <DocSubheading>Tier 2 — Semantic Review Checklist</DocSubheading>
        <p>
          When run via <InlineCode>intent_check_drift</InlineCode> or{" "}
          <InlineCode>--report</InlineCode>, RailSpec outputs a structured
          checklist for the coding agent or reviewer to verify that the
          implementation still honors every binding and edge case semantically.
        </p>
      </section>

      <section className="space-y-4">
        <DocHeading>Anti-Tampering diff-gate &amp; CI</DocHeading>
        <p>
          <InlineCode>railspec diff-gate</InlineCode> deterministically inspects
          unified git diffs and blocks:
        </p>
        <ul className="list-disc space-y-1.5 pl-5 text-zinc-300">
          <li>
            Edits, deletions, or stripped headers on{" "}
            <InlineCode>@railspec-generated</InlineCode> test files
          </li>
          <li>
            Test skips (<InlineCode>.skip(</InlineCode>,{" "}
            <InlineCode>xit(</InlineCode>,{" "}
            <InlineCode>pytest.mark.skip</InlineCode>)
          </li>
          <li>
            Type suppression hatches (<InlineCode>@ts-ignore</InlineCode>,{" "}
            <InlineCode>@ts-expect-error</InlineCode>,{" "}
            <InlineCode># type: ignore</InlineCode>)
          </li>
          <li>
            Mocking out <InlineCode>intent.entrypoint.function</InlineCode> in
            tests
          </li>
          <li>
            Weakened <InlineCode>invariants[]</InlineCode> or dropped{" "}
            <InlineCode>assertions[]</InlineCode> compared to{" "}
            <InlineCode>--base</InlineCode>
          </li>
        </ul>

        <CodeBlock
          id="drift-ci"
          label=".github/workflows/railspec.yml"
          copiedKey={copiedKey}
          onCopy={onCopy}
          code={`- name: RailSpec Contract Verification
  run: |
    npx railspec validate --all
    npx railspec drift --all --base origin/main --strict
    npx railspec diff-gate --base origin/main`}
        />
      </section>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Section 8: Policy Packs, Waivers & Audit Logs                              */
/* -------------------------------------------------------------------------- */

function PacksWaiversAuditSection({
  copiedKey,
  onCopy,
}: {
  copiedKey: string | null;
  onCopy: (k: string, t: string) => void;
}) {
  return (
    <>
      <section className="space-y-4">
        <DocHeading>Shared Policy Packs (kind: pack &amp; extends:)</DocHeading>
        <p>
          Author baseline guardrails and shared domain glossaries once as{" "}
          <InlineCode>kind: pack</InlineCode> and include them across
          repositories via <InlineCode>extends:</InlineCode>. RailSpec resolves
          inheritance deterministically (max depth 5, cycle detection, diamond
          conflict checks, path-traversal protection) and locks SHA-256 digests
          offline in <InlineCode>intent.lock.yaml</InlineCode>.
        </p>
        <CodeBlock
          id="packs-example"
          label="intent.yaml (consuming a pack with an audited override)"
          copiedKey={copiedKey}
          onCopy={onCopy}
          code={`version: "0.2"
id: "billing-service"
extends:
  - "./packs/security.intent.yaml"
  - "@acme/prod-safety@^1.0.0"
overrides:
  - target: "@acme/prod-safety::no-env-write"
    action: "replace"
    reason: "Fixture generator writes to test/.env.example only (SEC-412)."`}
        />
      </section>

      <section className="space-y-4">
        <DocHeading>Human Approvals &amp; Ed25519 Signed Waivers</DocHeading>
        <p>
          Invariants with{" "}
          <InlineCode>on_violation: &quot;require_approval&quot;</InlineCode>{" "}
          support cryptographically signed Ed25519 waiver tokens scoped either{" "}
          <InlineCode>once</InlineCode> (pinned to the exact tool payload
          SHA-256 hash) or <InlineCode>timeboxed</InlineCode> (capped at 4
          hours):
        </p>
        <CodeBlock
          id="waiver-yaml"
          label="Approval Policy Configuration"
          copiedKey={copiedKey}
          onCopy={onCopy}
          code={`invariants:
  - id: "prod-migration"
    when: "env == 'prod'"
    rule: "command !invokes 'prisma migrate deploy'"
    tools: ["shell"]
    on_violation: "require_approval"
    approval:
      route: "infra-oncall"
      allow_self_approval: false
      max_waiver_ttl: "2h"
      offline_fallback: "fail_closed"`}
        />
        <CodeBlock
          id="waiver-cli"
          label="Managing Local Waivers"
          copiedKey={copiedKey}
          onCopy={onCopy}
          code={`npx railspec waiver list
npx railspec waiver revoke <waiver-id>`}
        />
      </section>

      <section className="space-y-4">
        <DocHeading>Client-Side Redacted Audit Spool</DocHeading>
        <p>
          Every guardrail evaluation is redacted{" "}
          <strong className="text-white">client-side</strong> (
          <InlineCode>src/runtime/redact.ts</InlineCode>) to strip Bearer
          tokens, API keys, passwords, and private keys before writing to a
          bounded local JSONL spool at{" "}
          <InlineCode>~/.railspec/audit-spool.jsonl</InlineCode>. Secrets never
          leave your machine.
        </p>
        <CodeBlock
          id="audit-cli"
          label="Inspecting & Flushing Audit Logs"
          copiedKey={copiedKey}
          onCopy={onCopy}
          code={`npx railspec audit tail --limit 20
npx railspec audit preview
npx railspec audit flush --endpoint https://audit.example.com/ingest`}
        />
      </section>
    </>
  );
}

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
          id="rs-docs-bg"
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
          id="rs-docs-rail-l"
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
          id="rs-docs-rail-r"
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
      <rect width="64" height="64" rx="15" fill="url(#rs-docs-bg)" />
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
        stroke="url(#rs-docs-rail-l)"
        strokeWidth="3.75"
        strokeLinecap="round"
      />
      <path
        d="M29 48C29 32 39 24 51 15"
        stroke="url(#rs-docs-rail-r)"
        strokeWidth="3.75"
        strokeLinecap="round"
      />
      <circle cx="16" cy="48" r="2.75" fill="#818cf8" />
      <circle cx="51" cy="15" r="7.5" fill="#34d399" fillOpacity="0.18" />
      <circle cx="51" cy="15" r="4" fill="#34d399" />
    </svg>
  );
}
