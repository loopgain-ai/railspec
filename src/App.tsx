import {
  type ChangeEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AmbiguityIssue,
  type Binding,
  type FinalAuditResult,
  type IntentGraph,
  type SuggestedInvariant,
} from "./ir/schema";
import { type EpisodeStatusSnapshot } from "./ir/contract";
import { type CounterexampleCase } from "./engine/counterexamples";
import {
  clearStoredGraph,
  downloadTextFile,
  loadGraphFromStorage,
  parseIntentYaml,
  saveGraphToStorage,
} from "./ir/io";
import {
  getLlmProxyStatus,
  lintIntent,
  sortLintSuggestions,
} from "./engine/linter";
import {
  compileToAgentMarkdown,
  compileToPytest,
  compileToVitest,
  compileToYaml,
} from "./engine/compiler";
import {
  detectGraphDrift,
  reconcileStructuralDrift,
} from "./engine/drift";
import {
  type McpToolHydration,
  type StudioPhase,
  useMcpAppBridge,
} from "./mcp/useMcpAppBridge";
import { CounterexamplePanel } from "./components/CounterexamplePanel";
import { DriftPanel } from "./components/DriftPanel";
import { GuardrailPanel } from "./components/GuardrailPanel";
import { ReviewModePanel } from "./components/ReviewModePanel";
import { SpatialCanvas } from "./components/SpatialCanvas";
import {
  AGENT_SETUP_PROMPT,
  isWalkthroughDismissed,
  markWalkthroughDismissed,
  StudioWalkthrough,
} from "./components/StudioWalkthrough";

const TEMPLATES = [
  {
    id: "trial-expiry-notifier",
    name: "Trial Expiry Notifier",
    raw: "Notify active users when their trial is almost over.",
    schema: `CREATE TABLE users (\n  id UUID PRIMARY KEY,\n  status TEXT,\n  last_login_at TIMESTAMP,\n  trial_ends_at TIMESTAMP\n);`,
  },
  {
    id: "refund-approval",
    name: "Refund Policy",
    raw: "Flag large refunds immediately for finance review.",
    schema: `interface Payment {\n  id: string;\n  amount_cents: number;\n  currency: 'USD' | 'CAD';\n}`,
  },
];

type OutputTab = "yaml" | "markdown" | "vitest" | "pytest";

interface Notice {
  kind: "info" | "error";
  text: string;
}

function getInitialGraph(): { graph: IntentGraph; restoredAt: string | null } {
  const stored = loadGraphFromStorage();
  if (stored) {
    return { graph: stored.graph, restoredAt: stored.savedAt };
  }
  const t = TEMPLATES[0];
  return {
    graph: {
      version: "0.1",
      id: t.id,
      intent: { raw: t.raw, schema_context: t.schema },
      bindings: [],
      assertions: [],
      invariants: [],
    },
    restoredAt: null,
  };
}

function formatWorkspaceLabel(
  workspaceRoot: string | null | undefined,
  fallbackName?: string
): string {
  if (workspaceRoot) {
    const normalized = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "");
    const wtMatch = normalized.match(/\/worktrees\/([^/]+)\/([^/]+)$/);
    if (wtMatch) {
      return `${wtMatch[1]} / ${wtMatch[2]}`;
    }
    const base = normalized.split("/").pop();
    if (base) return base;
  }
  return fallbackName || "workspace";
}

function normalizeGraphForYaml(g: IntentGraph): IntentGraph {
  return {
    version: g.version ?? "0.1",
    ...(g.kind ? { kind: g.kind } : {}),
    id: g.id.trim() || "untitled-intent",
    ...(g.description ? { description: g.description } : {}),
    ...(g.extends?.length ? { extends: g.extends } : {}),
    intent: {
      raw: g.intent?.raw ?? "",
      schema_context: g.intent?.schema_context || undefined,
      ...(g.intent?.entrypoint ? { entrypoint: g.intent.entrypoint } : {}),
    },
    bindings: g.bindings,
    assertions: g.assertions,
    invariants: g.invariants,
    ...(g.overrides?.length ? { overrides: g.overrides } : {}),
    layout: g.layout?.nodes.length ? { nodes: g.layout.nodes } : undefined,
  };
}

export interface AppProps {
  onBackToHome?: () => void;
  initialPhase?: StudioPhase;
  initialMode?: "builder" | "review";
}

export default function App({
  onBackToHome,
  initialPhase,
  initialMode = "builder",
}: AppProps = {}) {
  const initial = useMemo(() => getInitialGraph(), []);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastSyncedYamlRef = useRef<string | null>(null);
  const hasHydratedFromServerRef = useRef(false);
  const activeSpecKeyRef = useRef<string | null>(null);
  const activeRawRef = useRef<string>(initial.graph.intent?.raw ?? "");
  const issuesRef = useRef<AmbiguityIssue[]>([]);

  const [studioMode, setStudioMode] = useState<"builder" | "review">(initialMode);
  const [phase, setPhase] = useState<StudioPhase>(initialPhase ?? "p1");
  const [outputTab, setOutputTab] = useState<OutputTab>("yaml");

  const [specId, setSpecId] = useState(initial.graph.id);
  const [raw, setRaw] = useState(initial.graph.intent?.raw ?? "");
  const [schemaContext, setSchemaContext] = useState(
    initial.graph.intent?.schema_context ?? ""
  );
  const [entrypoint, setEntrypoint] = useState<
    NonNullable<IntentGraph["intent"]>["entrypoint"]
  >(initial.graph.intent?.entrypoint);

  const [issues, setIssues] = useState<AmbiguityIssue[]>([]);
  issuesRef.current = issues;
  const [pushedIssuesByPhrase, setPushedIssuesByPhrase] = useState<
    Record<string, AmbiguityIssue>
  >({});
  const [pushedCases, setPushedCases] = useState<CounterexampleCase[]>([]);
  const [pushedInvariants, setPushedInvariants] = useState<
    SuggestedInvariant[]
  >([]);
  const [finalAudit, setFinalAudit] = useState<FinalAuditResult | null>(null);
  const [latestEpisode, setLatestEpisode] =
    useState<EpisodeStatusSnapshot | null>(null);
  const [showNewFeatureBar, setShowNewFeatureBar] = useState(false);
  const [newFeatureBrief, setNewFeatureBrief] = useState("");
  const [entrypointBannerDismissed, setEntrypointBannerDismissed] =
    useState(false);
  const [bindings, setBindings] = useState<Binding[]>(initial.graph.bindings);
  const [assertions, setAssertions] = useState<IntentGraph["assertions"]>(
    initial.graph.assertions
  );
  const [invariants, setInvariants] = useState<IntentGraph["invariants"]>(
    initial.graph.invariants
  );
  const [layoutNodes, setLayoutNodes] = useState<
    { id: string; x: number; y: number }[]
  >(initial.graph.layout?.nodes ?? []);

  const [activeIssue, setActiveIssue] = useState<AmbiguityIssue | null>(null);
  const [customDef, setCustomDef] = useState("");
  const [issueQuestion, setIssueQuestion] = useState("");
  const [editMode, setEditMode] = useState<"edit" | "bind">("edit");
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [agentPromptCopied, setAgentPromptCopied] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(initial.restoredAt);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [proxyStatus, setProxyStatus] = useState<{
    configured: boolean;
    model?: string;
  } | null>(null);
  const [walkthroughActive, setWalkthroughActive] = useState<boolean>(() => {
    const isMcpApp =
      typeof __RAILSPEC_MCP_APP__ !== "undefined" && __RAILSPEC_MCP_APP__;
    if (isMcpApp || initialMode !== "builder") return false;
    return !isWalkthroughDismissed();
  });
  const [modeBannerDismissed, setModeBannerDismissed] = useState(false);

  const hydrateFromGraph = useCallback(
    (next: IntentGraph, infoMessage?: string) => {
      setSpecId(next.id);
      setRaw(next.intent?.raw ?? "");
      setSchemaContext(next.intent?.schema_context ?? "");
      setEntrypoint(next.intent?.entrypoint);
      setIssues([]);
      setBindings(next.bindings);
      setAssertions(next.assertions);
      setInvariants(next.invariants);
      setLayoutNodes(next.layout?.nodes ?? []);
      setActiveIssue(null);
      setEditMode("edit");
      if (infoMessage) {
        setNotice({ kind: "info", text: infoMessage });
      }
    },
    []
  );

  const handleMcpHydrate = useCallback((payload: McpToolHydration) => {
    hasHydratedFromServerRef.current = true;
    const normalized = normalizeGraphForYaml(payload.graph);
    lastSyncedYamlRef.current = compileToYaml(normalized);

    const nextSpecKey = payload.specPath ?? payload.graph.id;
    const isSameSpec =
      activeSpecKeyRef.current !== null &&
      activeSpecKeyRef.current === nextSpecKey &&
      payload.source !== "switch";
    const incomingRaw = payload.graph.intent?.raw ?? "";
    const isSameRaw =
      isSameSpec && activeRawRef.current === incomingRaw;

    activeSpecKeyRef.current = nextSpecKey;
    activeRawRef.current = incomingRaw;

    setSpecId(payload.graph.id);
    setRaw(incomingRaw);
    setSchemaContext(payload.graph.intent?.schema_context ?? "");
    setEntrypoint(payload.graph.intent?.entrypoint);
    setBindings(payload.graph.bindings);
    setAssertions(payload.graph.assertions);
    setInvariants(payload.graph.invariants);
    setLayoutNodes(payload.graph.layout?.nodes ?? []);

    const boundPhrases = new Set(payload.graph.bindings.map((b) => b.phrase));
    if (payload.issues && payload.issues.length > 0) {
      setPushedIssuesByPhrase((prev) => {
        const next = isSameRaw ? { ...prev } : {};
        for (const item of payload.issues ?? []) {
          next[item.phrase] = item;
        }
        return next;
      });
    } else if (!isSameRaw) {
      setPushedIssuesByPhrase({});
    }
    const incomingIssues = (payload.issues ?? []).filter(
      (i) => !boundPhrases.has(i.phrase)
    );
    const remainingLocalIssues = issuesRef.current.filter(
      (i) =>
        !boundPhrases.has(i.phrase) &&
        incomingRaw.includes(i.phrase)
    );

    if (incomingIssues.length > 0) {
      issuesRef.current = incomingIssues;
      setIssues(incomingIssues);
      setEditMode("bind");
      setActiveIssue((prev) => {
        if (payload.source === "poll" && prev) {
          const kept = incomingIssues.find((i) => i.phrase === prev.phrase);
          if (kept) return kept;
        }
        return incomingIssues[0] ?? null;
      });
    } else if (
      payload.source === "poll" &&
      isSameRaw &&
      remainingLocalIssues.length > 0
    ) {
      // Background poll returned empty issues for the same spec & unchanged raw text
      // (e.g., MCP server restarted): keep local lint highlights instead of wiping them.
      issuesRef.current = remainingLocalIssues;
      setIssues(remainingLocalIssues);
      setActiveIssue((prev) =>
        prev && remainingLocalIssues.some((i) => i.phrase === prev.phrase)
          ? prev
          : null
      );
    } else if (payload.source === "poll" && isSameSpec) {
      issuesRef.current = [];
      setIssues([]);
      setActiveIssue(null);
      if (payload.graph.bindings.length > 0) {
        setEditMode((mode) => (mode === "edit" ? "edit" : "bind"));
      }
    } else {
      issuesRef.current = [];
      setIssues([]);
      setActiveIssue(null);
      setEditMode(payload.graph.bindings.length > 0 ? "bind" : "edit");
    }

    if (payload.counterexamples && payload.counterexamples.length > 0) {
      setPushedCases(payload.counterexamples);
    } else if (!isSameSpec) {
      setPushedCases([]);
    }

    if (
      payload.suggestedInvariants &&
      payload.suggestedInvariants.length > 0
    ) {
      setPushedInvariants(payload.suggestedInvariants);
    } else if (!isSameSpec) {
      setPushedInvariants([]);
    }

    if (payload.finalAudit) {
      setFinalAudit(payload.finalAudit);
    } else if (!isSameSpec) {
      setFinalAudit(null);
    }

    if (payload.latestEpisode !== undefined) {
      setLatestEpisode(payload.latestEpisode);
    } else if (!isSameSpec) {
      setLatestEpisode(null);
    }

    if (payload.phase) setPhase(payload.phase);
  }, []);

  const mcp = useMcpAppBridge(handleMcpHydrate);

  useEffect(() => {
    if (mcp.openedViaEntrypoint) {
      setEntrypointBannerDismissed(false);
    }
  }, [mcp.openedViaEntrypoint]);

  const graph: IntentGraph = useMemo(
    () => ({
      version: "0.1",
      id: specId.trim() || "untitled-intent",
      intent: {
        raw,
        schema_context: schemaContext || undefined,
        ...(entrypoint ? { entrypoint } : {}),
      },
      bindings,
      assertions,
      invariants,
      layout: layoutNodes.length ? { nodes: layoutNodes } : undefined,
    }),
    [specId, raw, schemaContext, entrypoint, bindings, assertions, invariants, layoutNodes]
  );

  const driftReport = useMemo(() => detectGraphDrift(graph), [graph]);
  const driftedNodeIds = useMemo(
    () => new Set(driftReport.driftedNodeIds),
    [driftReport]
  );

  // Check server-side LLM proxy status when running in standalone browser mode
  useEffect(() => {
    if (mcp.isEmbedded) return;
    getLlmProxyStatus().then(setProxyStatus);
  }, [mcp.isEmbedded]);

  // Autosave to localStorage (web) and eagerly sync to intent.yaml via MCP server (embedded MCP App)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (mcp.isConnected && mcp.canCallServerTools) {
        if (!hasHydratedFromServerRef.current) return;
        if (!mcp.initialized && !mcp.specPath) return;
        const nextYaml = compileToYaml(graph);
        if (nextYaml === lastSyncedYamlRef.current) return;
        mcp.saveGraphToServer(graph).then((ok) => {
          if (ok) {
            lastSyncedYamlRef.current = nextYaml;
            setSavedAt(new Date().toISOString());
          }
        });
      } else if (!mcp.isEmbedded) {
        const ts = saveGraphToStorage(graph);
        if (ts) setSavedAt(ts);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [graph, mcp]);

  const outputText =
    outputTab === "yaml"
      ? compileToYaml(graph)
      : outputTab === "markdown"
        ? compileToAgentMarkdown(graph)
        : outputTab === "pytest"
          ? compileToPytest(graph)
          : compileToVitest(graph);

  async function handleLint() {
    setLoading(true);
    setActiveIssue(null);
    setNotice(null);
    try {
      const res = await lintIntent(raw, schemaContext);
      setIssues(res.issues);
      setBindings([]);
      setEditMode("bind");
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Linting failed",
      });
    } finally {
      setLoading(false);
    }
  }

  async function handleHostLint() {
    const ok = await mcp.requestHostLint(graph);
    setNotice(
      ok
        ? {
            kind: "info",
            text: "Asked host agent to lint ambiguities against workspace schemas.",
          }
        : { kind: "error", text: "Host declined sending a message." }
    );
  }

  async function handleHostCounterexamples() {
    const ok = await mcp.requestHostCounterexamples(graph);
    setNotice(
      ok
        ? {
            kind: "info",
            text: "Asked host agent to probe edge-case counterexamples.",
          }
        : { kind: "error", text: "Host declined sending a message." }
    );
  }

  async function handleHostDriftAudit() {
    const ok = await mcp.requestHostDriftAudit(graph, driftReport);
    setNotice(
      ok
        ? {
            kind: "info",
            text: "Asked host agent to run a semantic code-vs-spec drift audit.",
          }
        : { kind: "error", text: "Host declined sending a message." }
    );
  }

  function handleAutoFixDrift() {
    const { graph: fixed, fixedCount } = reconcileStructuralDrift(graph);
    if (fixedCount === 0) return;
    hydrateFromGraph(
      fixed,
      `Auto-fixed ${fixedCount} structural drift item(s) in "${fixed.id}".`
    );
  }

  function applyBinding(
    issue: AmbiguityIssue,
    type: Binding["type"],
    definition: string,
    schema_ref?: string
  ) {
    setBindings((prev) => {
      const existingIdx = prev.findIndex((b) => b.phrase === issue.phrase);
      const existing = existingIdx >= 0 ? prev[existingIdx] : undefined;
      const nextNum =
        prev.reduce((max, b) => {
          const m = b.id.match(/^bind-(\d+)$/);
          return m ? Math.max(max, Number(m[1])) : max;
        }, 0) + 1;
      const nextBinding: Binding = {
        id: existing?.id ?? `bind-${nextNum}`,
        phrase: issue.phrase,
        start: issue.start,
        end: issue.end,
        type,
        schema_ref,
        definition,
      };
      if (existingIdx >= 0) {
        return prev.map((b, i) => (i === existingIdx ? nextBinding : b));
      }
      return [...prev, nextBinding];
    });
    if (issue.suggestions.length > 0) {
      setPushedIssuesByPhrase((prev) =>
        prev[issue.phrase] ? prev : { ...prev, [issue.phrase]: issue }
      );
    }
    const remaining = issuesRef.current.filter((i) => i.phrase !== issue.phrase);
    issuesRef.current = remaining;
    setIssues(remaining);
    setActiveIssue(remaining[0] ?? null);
    setCustomDef("");
  }

  function loadTemplate(t: (typeof TEMPLATES)[number]) {
    clearStoredGraph();
    hydrateFromGraph({
      version: "0.1",
      id: t.id,
      intent: { raw: t.raw, schema_context: t.schema },
      bindings: [],
      assertions: [],
      invariants: [],
    });
    setNotice(null);
    setModeBannerDismissed(false);
    setPhase("p1");
  }

  function startBlankSpec() {
    clearStoredGraph();
    hydrateFromGraph(
      {
        version: "0.1",
        id: "my-feature-spec",
        intent: { raw: "", schema_context: "" },
        bindings: [],
        assertions: [],
        invariants: [],
      },
      'Started a blank spec. Describe your feature in plain English, paste your schema, and download intent.yaml — or run "npx railspec setup" to use RailSpec live inside your coding agent.'
    );
    setModeBannerDismissed(false);
    setPhase("p1");
  }

  function dismissWalkthrough() {
    markWalkthroughDismissed();
    setWalkthroughActive(false);
  }

  function startWalkthrough() {
    setStudioMode("builder");
    setWalkthroughActive(true);
  }

  async function handleImportYaml(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = parseIntentYaml(text);
      hydrateFromGraph(
        parsed,
        `Loaded "${parsed.id}" from ${file.name} (${parsed.bindings.length} bindings, ${parsed.assertions.length} assertions, ${parsed.invariants.length} invariants).`
      );
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to import YAML",
      });
    }
  }

  function handleDownloadYaml() {
    downloadTextFile(
      `${graph.id}.intent.yaml`,
      compileToYaml(graph),
      "application/yaml;charset=utf-8"
    );
  }

  function handleDownloadActiveOutput() {
    if (outputTab === "yaml") {
      handleDownloadYaml();
    } else if (outputTab === "markdown") {
      downloadTextFile(
        `${graph.id}.spec.md`,
        outputText,
        "text/markdown;charset=utf-8"
      );
    } else if (outputTab === "pytest") {
      const pyName = graph.id.replace(/[^a-zA-Z0-9_]/g, "_").toLowerCase();
      downloadTextFile(
        `test_${pyName}.py`,
        outputText,
        "text/x-python;charset=utf-8"
      );
    } else {
      downloadTextFile(
        `${graph.id}.test.ts`,
        outputText,
        "text/typescript;charset=utf-8"
      );
    }
  }

  function renderAnnotatedText() {
    type Span =
      | {
          kind: "binding";
          start: number;
          end: number;
          phrase: string;
          binding: Binding;
          issue?: AmbiguityIssue;
        }
      | {
          kind: "issue";
          start: number;
          end: number;
          phrase: string;
          issue: AmbiguityIssue;
        };

    const spans: Span[] = [];
    const boundPhrases = new Set<string>();

    for (const b of bindings) {
      const start =
        typeof b.start === "number" &&
        typeof b.end === "number" &&
        raw.slice(b.start, b.end) === b.phrase
          ? b.start
          : raw.indexOf(b.phrase);
      if (start < 0) continue;
      boundPhrases.add(b.phrase);
      const matchingIssue =
        issues.find((i) => i.phrase === b.phrase) ??
        pushedIssuesByPhrase[b.phrase];
      spans.push({
        kind: "binding",
        start,
        end: start + b.phrase.length,
        phrase: b.phrase,
        binding: b,
        issue: matchingIssue,
      });
    }

    for (const issue of issues) {
      if (boundPhrases.has(issue.phrase)) continue;
      const start =
        raw.slice(issue.start, issue.end) === issue.phrase
          ? issue.start
          : raw.indexOf(issue.phrase);
      if (start < 0) continue;
      spans.push({
        kind: "issue",
        start,
        end: start + issue.phrase.length,
        phrase: issue.phrase,
        issue,
      });
    }

    if (spans.length === 0) return <span>{raw}</span>;

    spans.sort((a, b) => a.start - b.start);

    const parts: ReactNode[] = [];
    let cursor = 0;
    spans.forEach((span, idx) => {
      if (span.start < cursor) return;
      if (span.start > cursor) {
        parts.push(
          <span key={`t-${idx}`}>{raw.slice(cursor, span.start)}</span>
        );
      }
      if (span.kind === "binding") {
        const b = span.binding;
        parts.push(
          <button
            key={`b-${b.id}-${idx}`}
            onClick={() => {
              setActiveIssue(
                span.issue ?? {
                  phrase: b.phrase,
                  start: span.start,
                  end: span.end,
                  reason: `Bound as [${b.type}]${b.schema_ref ? ` → ${b.schema_ref}` : ""}`,
                  suggestions: [
                    {
                      label: "Current locked definition",
                      type: b.type,
                      schema_ref: b.schema_ref,
                      definition: b.definition,
                    },
                  ],
                }
              );
              setCustomDef(b.definition);
            }}
            className="mx-0.5 inline-flex items-center gap-1 rounded bg-emerald-500/20 px-1.5 py-0.5 text-emerald-300 border border-emerald-500/40 hover:border-emerald-400"
            title={`${b.type}: ${b.definition}`}
          >
            <span className="text-[10px] leading-none" aria-hidden="true">
              ✓
            </span>
            <span>{span.phrase}</span>
          </button>
        );
      } else {
        const issue = span.issue;
        parts.push(
          <button
            key={`i-${idx}`}
            onClick={() => {
              setActiveIssue(issue);
              setCustomDef("");
            }}
            className="mx-0.5 underline decoration-wavy decoration-amber-400 underline-offset-4 text-amber-200 hover:bg-amber-400/15 rounded px-0.5"
            title={issue.reason}
          >
            {issue.phrase}
          </button>
        );
      }
      cursor = span.end;
    });
    if (cursor < raw.length) {
      parts.push(<span key="tail">{raw.slice(cursor)}</span>);
    }
    return parts;
  }

  const formattedSavedTime = savedAt
    ? new Date(savedAt).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : null;

  const canDelegateToHost = mcp.isConnected && mcp.canSendMessage;
  const isRealProjectMode = mcp.isConnected || Boolean(mcp.specPath);
  const activeDemoTemplate = useMemo(
    () =>
      TEMPLATES.find(
        (t) => t.id === specId.trim() || (raw.trim() !== "" && raw.trim() === t.raw.trim())
      ) ?? null,
    [specId, raw]
  );

  // Auto-dismiss standalone walkthrough if host MCP connects
  useEffect(() => {
    if (isRealProjectMode && walkthroughActive) {
      setWalkthroughActive(false);
    }
  }, [isRealProjectMode, walkthroughActive]);

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 p-6 font-sans">
      <div className="max-w-7xl mx-auto space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {onBackToHome && !mcp.isConnected && (
                <button
                  type="button"
                  onClick={onBackToHome}
                  className="text-xs px-2.5 py-1 rounded-md border border-zinc-800 bg-zinc-900/80 text-zinc-300 hover:text-zinc-100 hover:border-zinc-700 transition mr-1"
                  aria-label="Back to RailSpec home page"
                >
                  ← Home
                </button>
              )}
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 64 64"
                fill="none"
                className="w-7 h-7 shrink-0"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="rs-app-bg" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#1c1c22" />
                    <stop offset="100%" stopColor="#09090b" />
                  </linearGradient>
                  <linearGradient id="rs-app-rail-l" x1="16" y1="48" x2="38" y2="15" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#6366f1" />
                    <stop offset="100%" stopColor="#a5b4fc" />
                  </linearGradient>
                  <linearGradient id="rs-app-rail-r" x1="29" y1="48" x2="51" y2="15" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#4f46e5" />
                    <stop offset="100%" stopColor="#34d399" />
                  </linearGradient>
                </defs>
                <rect width="64" height="64" rx="15" fill="url(#rs-app-bg)" />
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
                <line x1="17" y1="40" x2="30" y2="40" stroke="#38bdf8" strokeWidth="3" strokeLinecap="round" />
                <line x1="22.5" y1="29" x2="35.5" y2="29" stroke="#a78bfa" strokeWidth="3" strokeLinecap="round" />
                <line x1="31" y1="20" x2="44" y2="20" stroke="#fb7185" strokeWidth="3" strokeLinecap="round" />
                <path d="M16 48C16 32 26 24 38 15" stroke="url(#rs-app-rail-l)" strokeWidth="3.75" strokeLinecap="round" />
                <path d="M29 48C29 32 39 24 51 15" stroke="url(#rs-app-rail-r)" strokeWidth="3.75" strokeLinecap="round" />
                <circle cx="16" cy="48" r="2.75" fill="#818cf8" />
                <circle cx="51" cy="15" r="7.5" fill="#34d399" fillOpacity="0.18" />
                <circle cx="51" cy="15" r="4" fill="#34d399" />
              </svg>
              <h1 className="text-xl font-semibold tracking-tight">
                RailSpec
              </h1>
              <span className="text-xs font-mono text-indigo-400">
                Executable Intent · IR v0.1
              </span>
              {mcp.isConnected ? (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full border bg-indigo-500/15 border-indigo-500/40 text-indigo-300">
                  {mcp.connectionMode === "local-studio"
                    ? "Local Studio Synced"
                    : "Host Agent Connected"}
                </span>
              ) : (
                proxyStatus && (
                  <span
                    className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${
                      proxyStatus.configured
                        ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                        : "bg-zinc-900 border-zinc-700 text-zinc-400"
                    }`}
                    title={
                      proxyStatus.configured
                        ? `Server-side LLM proxy active (${proxyStatus.model})`
                        : "No API key needed inside AI agents (Antigravity, Claude Code, Codex, Grok Build/Cursor). For standalone browser Live LLM mode, set LLM_API_KEY in .env."
                    }
                  >
                    {proxyStatus.configured
                      ? `Live LLM Proxy (${proxyStatus.model})`
                      : "Offline Demo"}
                  </span>
                )
              )}
              {mcp.canToggleFullscreen && (
                <button
                  onClick={() => void mcp.toggleFullscreen()}
                  className="text-[10px] font-mono px-2 py-0.5 rounded-full border bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-indigo-400 transition"
                  title={
                    mcp.displayMode === "fullscreen"
                      ? "Return RailSpec Studio to inline mode"
                      : "Expand RailSpec Studio to fullscreen"
                  }
                >
                  {mcp.displayMode === "fullscreen" ? "Compact" : "Expand"}
                </button>
              )}
              <button
                onClick={() =>
                  setStudioMode((m) => (m === "review" ? "builder" : "review"))
                }
                className={`text-[10px] font-mono px-2 py-0.5 rounded-full border transition ${
                  studioMode === "review"
                    ? "bg-indigo-500/20 border-indigo-400/50 text-indigo-200"
                    : "bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-indigo-400"
                }`}
                title="Toggle Plain-English Review Mode for PMs and Stakeholders"
              >
                {studioMode === "review" ? "Review Mode" : "Builder Mode"}
              </button>
              <button
                onClick={() => setPhase("p5")}
                className={`text-[10px] font-mono px-2 py-0.5 rounded-full border transition ${
                  !driftReport.clean
                    ? "bg-amber-500/15 border-amber-500/40 text-amber-300 hover:border-amber-300"
                    : finalAudit?.status === "fail"
                      ? "bg-rose-500/15 border-rose-500/40 text-rose-300 hover:border-rose-300"
                      : finalAudit?.status === "warn"
                        ? "bg-amber-500/15 border-amber-500/40 text-amber-300 hover:border-amber-300"
                        : "bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:border-emerald-400"
                }`}
                title={
                  !driftReport.clean
                    ? "View Tier 1 structural drift findings"
                    : finalAudit?.status === "fail"
                      ? "Tier 2 / workspace audit failed — click to inspect"
                      : !schemaContext.trim() && !finalAudit
                        ? "Structural spec checks passed (schema_context is empty; run intent_check_drift with schema/test files to verify code & DB)"
                        : "View Tier 1 & Tier 2 drift verification"
                }
              >
                {!driftReport.clean
                  ? `${driftReport.findings.length} drift`
                  : finalAudit?.status === "fail"
                    ? "audit fail"
                    : finalAudit?.status === "warn"
                      ? "audit warn"
                      : !schemaContext.trim() && !finalAudit
                        ? "0 spec drift"
                        : "0 drift"}
              </button>
              {mcp.isConnected &&
                mcp.isLocked &&
                (mcp.workspaceRoot || mcp.specPath) && (
                  <span
                    className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-sky-500/15 border border-sky-400/30 text-sky-300 max-w-[260px] truncate"
                    title={`Locked to ${mcp.specPath ?? mcp.workspaceRoot} — background conversations in other worktrees or projects will not switch this pane.`}
                  >
                    Locked: {formatWorkspaceLabel(mcp.workspaceRoot)}
                  </span>
                )}
              {!isRealProjectMode && (
                <button
                  type="button"
                  onClick={startWalkthrough}
                  className="text-[10px] font-mono px-2 py-0.5 rounded-full border bg-indigo-500/15 border-indigo-400/40 text-indigo-200 hover:bg-indigo-500/25 hover:border-indigo-400 transition"
                  title="Start the interactive guided walkthrough of RailSpec Studio"
                >
                  ? Walkthrough
                </button>
              )}
              {formattedSavedTime && (
                <span className="text-[10px] font-mono text-zinc-500">
                  {mcp.isConnected ? "Synced" : "Autosaved"} {formattedSavedTime}
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-400 break-words [overflow-wrap:anywhere]">
              {mcp.specPath
                ? `File: ${mcp.specPath}`
                : mcp.workspaceRoot && !mcp.initialized
                  ? `Workspace: ${mcp.workspaceRoot} (no intent.yaml yet)`
                  : "Typed NL → Counterexamples → Runtime Guardrails → Spatial Canvas → Drift"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isRealProjectMode ? (
              <>
                {mcp.recentWorkspaces.length > 1 && mcp.canCallServerTools && (
                    <select
                      value={mcp.workspaceRoot ?? ""}
                      onChange={async (e) => {
                        const nextRoot = e.target.value;
                        const target = mcp.recentWorkspaces.find(
                          (w) => w.workspaceRoot === nextRoot
                        );
                        if (!target?.specPath) return;
                        const ok = await mcp.switchSpec(target.specPath);
                        if (ok) {
                          setNotice({
                            kind: "info",
                            text: `Locked pane to ${formatWorkspaceLabel(target.workspaceRoot, target.name)}.`,
                          });
                        }
                      }}
                      aria-label="Switch project or worktree"
                      title="Switch project or worktree"
                      className="text-xs px-2.5 py-1.5 rounded-md bg-zinc-900 border border-zinc-700 hover:border-indigo-400 text-zinc-200 font-mono max-w-[220px]"
                    >
                      {mcp.recentWorkspaces.map((w) => (
                        <option
                          key={w.workspaceRoot}
                          value={w.workspaceRoot}
                          disabled={!w.specPath && !w.active}
                        >
                          {formatWorkspaceLabel(w.workspaceRoot, w.name)}
                        </option>
                      ))}
                    </select>
                  )}
                {mcp.availableSpecs.length > 0 && mcp.canCallServerTools && (
                  <select
                    value={mcp.specPath ?? ""}
                    onChange={async (e) => {
                      const nextPath = e.target.value;
                      if (!nextPath) return;
                      const ok = await mcp.switchSpec(nextPath);
                      if (ok) {
                        setNotice({
                          kind: "info",
                          text: `Switched active spec to ${nextPath}.`,
                        });
                      }
                    }}
                    aria-label="Switch workspace spec"
                    className="text-xs px-2.5 py-1.5 rounded-md bg-zinc-900 border border-zinc-700 hover:border-indigo-400 text-zinc-200 font-mono max-w-[280px]"
                  >
                    {!mcp.specPath && (
                      <option value="">(no intent.yaml)</option>
                    )}
                    {mcp.availableSpecs.map((s) => (
                      <option key={s.path} value={s.path}>
                        {s.relativePath}
                      </option>
                    ))}
                  </select>
                )}
                {canDelegateToHost && (
                  <>
                    <button
                      onClick={() => setShowNewFeatureBar((prev) => !prev)}
                      className="text-xs px-3 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white font-medium transition"
                    >
                      + New Feature Spec
                    </button>
                    <button
                      onClick={async () => {
                        const hasRepo = Boolean(
                          mcp.initialized &&
                            mcp.specPath &&
                            mcp.availableSpecs.some(
                              (s) => s.path === mcp.specPath && s.scope === "repo"
                            )
                        );
                        const ok = await mcp.requestRepoSpec(hasRepo);
                        if (ok) {
                          setNotice({
                            kind: "info",
                            text: hasRepo
                              ? "Asked host agent to refresh the repo-level intent.yaml."
                              : "Asked host agent to generate a repo-level intent.yaml.",
                          });
                        }
                      }}
                      className="text-xs px-3 py-1.5 rounded-md bg-zinc-900 border border-zinc-700 hover:border-emerald-400 text-zinc-200 font-medium transition"
                    >
                      {mcp.initialized &&
                      mcp.specPath &&
                      mcp.availableSpecs.some(
                        (s) => s.path === mcp.specPath && s.scope === "repo"
                      )
                        ? "Refresh Repo Spec"
                        : "Generate Repo Spec"}
                    </button>
                    <button
                      onClick={async () => {
                        const ok = await mcp.syncCurrentRepo();
                        if (ok) {
                          setNotice({
                            kind: "info",
                            text: "Asked current chat to load this project's intent.yaml into Studio.",
                          });
                        }
                      }}
                      className="text-xs px-2.5 py-1.5 rounded-md bg-zinc-900 border border-zinc-700 hover:border-indigo-400 text-zinc-300 transition"
                      title="Load the active chat project's intent.yaml into Studio"
                    >
                      Sync Repo
                    </button>
                  </>
                )}
                {mcp.canCallServerTools && (
                  <button
                    onClick={async () => {
                      const reloaded = await mcp.refreshFromServer(true);
                      setNotice({
                        kind: "info",
                        text: reloaded
                          ? "Reloaded latest intent.yaml from disk."
                          : "intent.yaml is already up to date.",
                      });
                    }}
                    className="text-xs px-2.5 py-1.5 rounded-md bg-zinc-900 border border-zinc-700 hover:border-emerald-400 text-zinc-200 transition"
                    title="Reload latest intent.yaml from disk"
                  >
                    ↻ Refresh
                  </button>
                )}
              </>
            ) : (
              <div
                data-tour="toolbar-work-modes"
                className="flex flex-wrap items-center gap-2.5"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".yaml,.yml"
                  onChange={handleImportYaml}
                  className="hidden"
                />

                {/* Group 1: Built-in Offline Demo Examples */}
                <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-indigo-500/25 bg-indigo-950/15 px-2 py-1">
                  <span
                    className="text-[10px] font-mono uppercase tracking-wider text-indigo-300/90 px-1"
                    title="Built-in offline examples with pre-configured linting and edge cases"
                  >
                    Demo Examples
                  </span>
                  {TEMPLATES.map((t) => {
                    const isSelected = activeDemoTemplate?.id === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => loadTemplate(t)}
                        className={`text-xs px-2.5 py-1 rounded-md border transition ${
                          isSelected
                            ? "bg-indigo-600/25 border-indigo-400/60 text-indigo-100 font-medium"
                            : "bg-zinc-900 border-zinc-800 text-zinc-300 hover:border-indigo-400/50 hover:text-zinc-100"
                        }`}
                        title={`Load the "${t.name}" interactive demo`}
                      >
                        {t.name}
                      </button>
                    );
                  })}
                </div>

                {/* Group 2: Your Own Spec */}
                <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-950/10 px-2 py-1">
                  <span
                    className="text-[10px] font-mono uppercase tracking-wider text-emerald-300/90 px-1"
                    title="Author, import, or export your own intent.yaml for your repository"
                  >
                    Your Own Spec
                  </span>
                  <button
                    type="button"
                    onClick={startBlankSpec}
                    className={`text-xs px-2.5 py-1 rounded-md border transition ${
                      !activeDemoTemplate
                        ? "bg-emerald-600/25 border-emerald-400/60 text-emerald-100 font-medium"
                        : "bg-zinc-900 border-zinc-700 text-zinc-200 hover:border-emerald-400"
                    }`}
                    title="Start a blank spec for your own feature or repo"
                  >
                    + New Spec
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="text-xs px-2.5 py-1 rounded-md bg-zinc-900 border border-zinc-700 hover:border-indigo-400 text-zinc-200 transition"
                    title="Import an existing intent.yaml file from your computer"
                  >
                    Load intent.yaml
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadYaml}
                    className="text-xs px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white font-medium transition"
                    title="Download this spec as an intent.yaml file for your repo"
                  >
                    Download intent.yaml
                  </button>
                </div>
              </div>
            )}
          </div>
        </header>

        {isRealProjectMode &&
          mcp.canSendMessage &&
          mcp.openedViaEntrypoint &&
          !entrypointBannerDismissed &&
          (mcp.workspaceRoot || mcp.specPath) && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/35 bg-sky-950/25 px-3.5 py-2 text-xs text-sky-100">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sky-300 font-medium">
                  Opened from <code className="font-mono">+</code> on{" "}
                  <code className="font-mono text-sky-200">
                    {formatWorkspaceLabel(mcp.workspaceRoot)}
                  </code>
                </span>
                <span className="text-zinc-400">
                  — wrong worktree for this chat?
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={async () => {
                    setEntrypointBannerDismissed(true);
                    const ok = await mcp.syncCurrentRepo();
                    if (ok) {
                      setNotice({
                        kind: "info",
                        text: "Asked current chat to load and lock this worktree's intent.yaml.",
                      });
                    }
                  }}
                  className="px-2.5 py-1 rounded-md bg-sky-600 hover:bg-sky-500 text-white font-medium transition"
                >
                  Sync to this chat
                </button>
                {mcp.recentWorkspaces.length > 1 && (
                  <span className="text-[11px] text-zinc-400">
                    or pick from the dropdown
                  </span>
                )}
                <button
                  onClick={() => setEntrypointBannerDismissed(true)}
                  aria-label="Dismiss worktree notice"
                  title="Dismiss"
                  className="px-1.5 py-0.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/80 transition"
                >
                  ×
                </button>
              </div>
            </div>
          )}

        {showNewFeatureBar && canDelegateToHost && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await mcp.requestNewFeatureSpec(newFeatureBrief);
              if (ok) {
                setNewFeatureBrief("");
                setShowNewFeatureBar(false);
                setNotice({
                  kind: "info",
                  text: "Asked host agent to create a new feature spec under specs/.",
                });
              }
            }}
            className="flex flex-wrap items-center gap-2 rounded-lg border border-indigo-500/40 bg-indigo-950/25 px-3.5 py-2.5 text-xs"
          >
            <span className="font-medium text-indigo-200 whitespace-nowrap">
              New Feature Spec:
            </span>
            <input
              value={newFeatureBrief}
              onChange={(e) => setNewFeatureBrief(e.target.value)}
              placeholder="Briefly describe the feature (e.g. 'Stripe webhook retry queue') or leave blank..."
              className="flex-1 min-w-[200px] bg-zinc-950 border border-zinc-700 rounded-md px-2.5 py-1.5 text-xs text-zinc-100"
              autoFocus
            />
            <button
              type="submit"
              className="px-3 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
            >
              Start Feature Spec
            </button>
            <button
              type="button"
              onClick={() => setShowNewFeatureBar(false)}
              className="px-2 py-1 text-zinc-400 hover:text-zinc-200"
            >
              Cancel
            </button>
          </form>
        )}

        {mcp.isConnected && !mcp.initialized && mcp.workspaceRoot && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-950/25 px-3.5 py-2.5 text-xs text-amber-100">
            <span>
              No <code className="font-mono">intent.yaml</code> found in{" "}
              <strong className="font-mono">
                {mcp.workspaceRoot.split("/").pop()}
              </strong>{" "}
              yet. Generate a repo spec or start a new feature spec for this
              project.
            </span>
            {canDelegateToHost && (
              <button
                onClick={() => void mcp.requestRepoSpec(false)}
                className="px-3 py-1 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold"
              >
                Generate Repo Spec
              </button>
            )}
          </div>
        )}

        {!isRealProjectMode &&
          !modeBannerDismissed &&
          !walkthroughActive &&
          studioMode === "builder" && (
            <div
              className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2 text-xs ${
                activeDemoTemplate
                  ? "border-indigo-500/30 bg-indigo-950/20 text-indigo-100"
                  : "border-emerald-500/30 bg-emerald-950/15 text-emerald-100"
              }`}
            >
              {activeDemoTemplate ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[10px] uppercase px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300">
                    Demo Sandbox
                  </span>
                  <span className="text-zinc-300">
                    Exploring{" "}
                    <strong className="text-zinc-100">
                      {activeDemoTemplate.name}
                    </strong>{" "}
                    with built-in offline linting &amp; edge cases. Want to use
                    RailSpec on your own project?
                  </span>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[10px] uppercase px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
                    Your Own Spec
                  </span>
                  <span className="text-zinc-300">
                    {proxyStatus?.configured
                      ? "Live LLM proxy active — lint and probe your custom spec directly, then download intent.yaml."
                      : "Author & download intent.yaml here, or connect your coding agent via "}
                    {!proxyStatus?.configured && (
                      <code className="font-mono text-emerald-300">
                        npx railspec setup
                      </code>
                    )}
                    {!proxyStatus?.configured &&
                      " for live linting against your real repo schemas (no API key needed)."}
                  </span>
                </div>
              )}
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(AGENT_SETUP_PROMPT).then(() => {
                      setAgentPromptCopied(true);
                      window.setTimeout(() => setAgentPromptCopied(false), 2200);
                    }).catch(() => {});
                  }}
                  title={`Copies: "${AGENT_SETUP_PROMPT}"`}
                  className="text-[11px] px-2.5 py-1 rounded-md border border-emerald-500/40 bg-emerald-950/30 hover:border-emerald-400 text-emerald-200 font-medium transition"
                >
                  {agentPromptCopied
                    ? "✓ Prompt Copied"
                    : "Copy Agent Setup Prompt"}
                </button>
                <button
                  type="button"
                  onClick={startWalkthrough}
                  className="text-[11px] px-2.5 py-1 rounded-md border border-indigo-400/40 bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 font-medium transition"
                >
                  Guided Tour
                </button>
                <button
                  type="button"
                  onClick={() => setModeBannerDismissed(true)}
                  aria-label="Dismiss mode banner"
                  className="text-zinc-400 hover:text-zinc-100 px-1 py-0.5 rounded hover:bg-zinc-800/80 transition"
                >
                  ✕
                </button>
              </div>
            </div>
          )}

        {notice && (
          <div
            className={`flex items-center justify-between rounded-lg border px-3.5 py-2 text-xs ${
              notice.kind === "error"
                ? "bg-rose-950/40 border-rose-500/40 text-rose-200"
                : "bg-emerald-950/30 border-emerald-500/40 text-emerald-200"
            }`}
          >
            <span>{notice.text}</span>
            <button
              onClick={() => setNotice(null)}
              className="ml-4 opacity-70 hover:opacity-100"
            >
              ✕
            </button>
          </div>
        )}

        {studioMode === "review" ? (
          <ReviewModePanel
            graph={graph}
            yamlPreview={compileToYaml(graph)}
            onSwitchToBuilder={() => setStudioMode("builder")}
          />
        ) : (
          <>
        {/* Phase Switcher & Spec ID */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <nav className="flex flex-wrap gap-2">
            {(() => {
              const boundPhrases = new Set(bindings.map((b) => b.phrase));
              const unresolvedIssues = issues.filter(
                (i) => !boundPhrases.has(i.phrase)
              );
              const unresolvedPushedCases = pushedCases.filter(
                (c) => !assertions.some((a) => a.id === c.id)
              );
              const allPushedCasesLocked = unresolvedPushedCases.length === 0;
              const tabs: Array<{
                id: StudioPhase;
                label: string;
                done: boolean;
              }> = [
                {
                  id: "p1",
                  label: `1. Typed NL (${bindings.length})`,
                  done: bindings.length > 0 && unresolvedIssues.length === 0,
                },
                {
                  id: "p2",
                  label:
                    unresolvedPushedCases.length > 0
                      ? `2. Edge Cases (${assertions.length} · ${unresolvedPushedCases.length} open)`
                      : `2. Edge Cases (${assertions.length})`,
                  done: assertions.length > 0 && allPushedCasesLocked,
                },
                {
                  id: "p3",
                  label: `3. Guardrails (${invariants.length})`,
                  done: invariants.length > 0,
                },
                {
                  id: "p4",
                  label: "4. Spatial Canvas",
                  done:
                    layoutNodes.length > 0 ||
                    (bindings.length > 0 &&
                      assertions.length > 0 &&
                      invariants.length > 0),
                },
                {
                  id: "p5",
                  label: `5. Drift & Verify (${driftReport.findings.length})`,
                  done:
                    driftReport.clean &&
                    (bindings.length > 0 ||
                      assertions.length > 0 ||
                      invariants.length > 0),
                },
              ];

              const renderTab = (tab: (typeof tabs)[number]) => {
                const isActive = phase === tab.id;
                return (
                  <button
                    key={tab.id}
                    data-tour={`phase-${tab.id}`}
                    onClick={() => setPhase(tab.id)}
                    className={`text-xs px-3.5 py-2 rounded-lg border font-medium transition inline-flex items-center gap-1.5 ${
                      isActive
                        ? tab.done
                          ? "bg-emerald-600 border-emerald-500 text-white"
                          : "bg-indigo-600 border-indigo-500 text-white"
                        : tab.done
                          ? "bg-emerald-950/35 border-emerald-500/40 text-emerald-300 hover:border-emerald-400"
                          : "bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {tab.done && (
                      <span
                        className="text-[11px] font-bold leading-none"
                        aria-label="Complete"
                      >
                        ✓
                      </span>
                    )}
                    <span>{tab.label}</span>
                  </button>
                );
              };

              return (
                <>
                  {tabs.slice(0, 3).map(renderTab)}
                  <div
                    data-tour="phase-p4-p5"
                    className="inline-flex flex-wrap gap-2"
                  >
                    {tabs.slice(3).map(renderTab)}
                  </div>
                </>
              );
            })()}
          </nav>

          <label className="flex items-center gap-2 text-xs text-zinc-400">
            <span className="uppercase tracking-wider text-[10px]">
              Spec ID
            </span>
            <input
              value={specId}
              onChange={(e) => setSpecId(e.target.value)}
              className="bg-zinc-900 border border-zinc-800 rounded-md px-2.5 py-1.5 font-mono text-xs text-zinc-200 focus:outline-none focus:border-indigo-500 w-52"
              placeholder="my-intent-spec"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Active Phase Lens */}
          <div className="lg:col-span-7 space-y-4">
            {phase === "p1" && (
              <>
                <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
                  <div className="flex flex-wrap justify-between items-center gap-2">
                    <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
                      Plain-English Intent
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {editMode === "bind" && (
                        <button
                          onClick={() => setEditMode("edit")}
                          className="text-xs px-2.5 py-1 rounded bg-zinc-800"
                        >
                          Edit Text
                        </button>
                      )}
                      {canDelegateToHost && (
                        <button
                          onClick={handleHostLint}
                          className="text-xs px-3 py-1 rounded bg-indigo-600 hover:bg-indigo-500 font-medium text-white"
                        >
                          Lint with Host Agent
                        </button>
                      )}
                      {!isRealProjectMode && (
                        <button
                          data-tour="lint-btn"
                          onClick={handleLint}
                          disabled={loading}
                          className="text-xs px-3 py-1 rounded font-medium bg-indigo-600 hover:bg-indigo-500 text-white"
                        >
                          {loading ? "Linting..." : "Lint Ambiguity"}
                        </button>
                      )}
                    </div>
                  </div>

                  {editMode === "edit" ? (
                    <textarea
                      data-tour="intent-editor"
                      value={raw}
                      onChange={(e) => setRaw(e.target.value)}
                      rows={3}
                      placeholder="Describe your feature requirement in plain English (e.g. 'Notify active users when their trial is almost over.')"
                      className="w-full bg-zinc-950 border border-zinc-800 rounded-lg p-3 text-base placeholder:text-zinc-600"
                    />
                  ) : (
                    <div
                      data-tour="intent-editor"
                      className="min-h-[84px] bg-zinc-950 border border-zinc-800 rounded-lg p-3 text-base leading-relaxed"
                    >
                      {renderAnnotatedText()}
                    </div>
                  )}
                </div>

                {activeIssue && (
                  <div
                    data-tour="resolve-issue-card"
                    className="bg-zinc-900 border border-amber-500/40 rounded-xl p-4 space-y-3"
                  >
                    <div className="flex justify-between">
                      <div>
                        <span className="text-sm font-semibold text-amber-300">
                          Resolve &quot;{activeIssue.phrase}&quot;
                        </span>
                        <p className="text-xs text-zinc-400">
                          {activeIssue.reason}
                        </p>
                      </div>
                      <button
                        onClick={() => setActiveIssue(null)}
                        className="text-xs text-zinc-500 hover:text-zinc-300"
                      >
                        Close
                      </button>
                    </div>
                    <div className="space-y-2">
                      {sortLintSuggestions(activeIssue.suggestions).map(
                        (s, i) => {
                          const currentBinding = bindings.find(
                            (b) => b.phrase === activeIssue.phrase
                          );
                          const isCurrent = Boolean(
                            currentBinding &&
                              currentBinding.definition === s.definition &&
                              (currentBinding.schema_ref ?? "") ===
                                (s.schema_ref ?? "")
                          );
                          const isRecommended =
                            Boolean(s.recommended) ||
                            /\(recommended\)/i.test(s.label);
                          const cleanLabel = s.label
                            .replace(/\s*\(recommended\)\s*/gi, " ")
                            .trim();
                          return (
                            <button
                              key={i}
                              onClick={() =>
                                applyBinding(
                                  activeIssue,
                                  s.type,
                                  s.definition,
                                  s.schema_ref
                                )
                              }
                              title={s.rationale}
                              className={`w-full text-left p-2.5 rounded-lg bg-zinc-950 border transition ${
                                isCurrent
                                  ? "border-indigo-400 bg-indigo-950/20"
                                  : isRecommended
                                    ? "border-emerald-500/50 hover:border-emerald-400"
                                    : "border-zinc-800 hover:border-indigo-500"
                              }`}
                            >
                              <div className="flex justify-between gap-2 text-xs font-medium">
                                <span>
                                  {cleanLabel}
                                  {isCurrent && (
                                    <span className="ml-1.5 px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-semibold">
                                      Current
                                    </span>
                                  )}
                                  {isRecommended && (
                                    <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 font-semibold">
                                      (Recommended)
                                    </span>
                                  )}
                                </span>
                                <span className="font-mono text-indigo-400 shrink-0">
                                  {s.type}
                                </span>
                              </div>
                              <code className="text-xs text-zinc-400">
                                {s.definition}
                              </code>
                              {s.schema_ref && (
                                <p className="text-[10px] font-mono text-zinc-500 mt-0.5">
                                  {s.schema_ref}
                                </p>
                              )}
                              {s.rationale && (
                                <p className="text-[11px] text-zinc-500 mt-1">
                                  {s.rationale}
                                </p>
                              )}
                            </button>
                          );
                        }
                      )}
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={customDef}
                        onChange={(e) => setCustomDef(e.target.value)}
                        placeholder="Custom exact rule..."
                        className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs"
                      />
                      <button
                        onClick={() => {
                          if (!customDef.trim()) return;
                          const existingBinding = bindings.find(
                            (b) => b.phrase === activeIssue.phrase
                          );
                          applyBinding(
                            activeIssue,
                            existingBinding?.type ?? "custom",
                            customDef.trim(),
                            existingBinding?.schema_ref
                          );
                        }}
                        className="text-xs px-3 py-1.5 rounded-lg bg-emerald-600 font-medium"
                      >
                        Bind
                      </button>
                    </div>
                    {canDelegateToHost && (
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          const ok = await mcp.askAgentAboutIssue(
                            graph,
                            activeIssue,
                            issueQuestion
                          );
                          if (ok) {
                            setIssueQuestion("");
                            setNotice({
                              kind: "info",
                              text: `Asked host agent about "${activeIssue.phrase}" in chat.`,
                            });
                          }
                        }}
                        className="flex gap-2 pt-2 border-t border-zinc-800/80"
                      >
                        <input
                          value={issueQuestion}
                          onChange={(e) => setIssueQuestion(e.target.value)}
                          placeholder={`Ask agent about "${activeIssue.phrase}" (or leave blank to explain)...`}
                          className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs"
                        />
                        <button
                          type="submit"
                          className="text-xs px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium whitespace-nowrap"
                        >
                          Ask Agent
                        </button>
                      </form>
                    )}
                  </div>
                )}

                <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-2">
                  <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
                    Schema Context
                  </span>
                  <textarea
                    value={schemaContext}
                    onChange={(e) => setSchemaContext(e.target.value)}
                    rows={5}
                    placeholder="Paste relevant SQL tables, TypeScript interfaces, or API schemas here so terms can be bound to real fields..."
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-lg p-3 font-mono text-xs text-zinc-300 placeholder:text-zinc-600"
                  />
                </div>
              </>
            )}

            {phase === "p2" && (
              <CounterexamplePanel
                key={specId}
                graph={graph}
                assertions={assertions}
                pushedCases={pushedCases}
                isRealProjectMode={isRealProjectMode}
                onAssertionsChange={setAssertions}
                onDelegateToHostAgent={
                  canDelegateToHost ? handleHostCounterexamples : undefined
                }
                onAskAgentAboutCase={
                  canDelegateToHost
                    ? async (item, question) => {
                        const ok = await mcp.askAgentAboutCounterexample(
                          graph,
                          item,
                          question
                        );
                        if (ok) {
                          setNotice({
                            kind: "info",
                            text: `Asked host agent about ${item.id} in chat.`,
                          });
                        }
                      }
                    : undefined
                }
              />
            )}

            {phase === "p3" && (
              <GuardrailPanel
                invariants={invariants}
                suggestedInvariants={pushedInvariants}
                isRealProjectMode={isRealProjectMode}
                onInvariantsChange={setInvariants}
                onDelegateToHostAgent={
                  canDelegateToHost
                    ? async () => {
                        const ok = await mcp.requestHostGuardrails(graph);
                        if (ok) {
                          setNotice({
                            kind: "info",
                            text: "Asked host agent to suggest tailored guardrails.",
                          });
                        }
                      }
                    : undefined
                }
                onAskAgentAboutGuardrail={
                  canDelegateToHost
                    ? async (item, question) => {
                        const ok = await mcp.askAgentAboutGuardrail(
                          graph,
                          item,
                          question
                        );
                        if (ok) {
                          setNotice({
                            kind: "info",
                            text: `Asked host agent about "${item.label}" in chat.`,
                          });
                        }
                      }
                    : undefined
                }
              />
            )}

            {phase === "p4" && (
              <SpatialCanvas
                graph={graph}
                driftedNodeIds={driftedNodeIds}
                onLayoutChange={setLayoutNodes}
                onNavigatePhase={setPhase}
              />
            )}

            {phase === "p5" && (
              <DriftPanel
                report={driftReport}
                finalAudit={finalAudit}
                latestEpisode={latestEpisode}
                onAutoFix={handleAutoFixDrift}
                onRunSemanticAudit={
                  canDelegateToHost ? handleHostDriftAudit : undefined
                }
                onResolveFinding={
                  canDelegateToHost
                    ? async (finding, note) => {
                        const ok = await mcp.askAgentToResolveDrift(
                          graph,
                          finding,
                          note
                        );
                        if (ok) {
                          setNotice({
                            kind: "info",
                            text: `Asked host agent to resolve drift finding ${finding.nodeId ? `#${finding.nodeId}` : finding.id} in chat.`,
                          });
                        }
                      }
                    : undefined
                }
              />
            )}
          </div>

          {/* Right: Live Shared IR & Compilers */}
          <div
            data-tour="output-pane"
            className="lg:col-span-5 bg-zinc-900 border border-zinc-800 rounded-xl p-4 flex flex-col"
          >
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex gap-1 bg-zinc-950 p-1 rounded-lg border border-zinc-800">
                {(["yaml", "markdown", "vitest", "pytest"] as OutputTab[]).map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setOutputTab(tab)}
                    className={`text-xs px-2.5 py-1 rounded-md ${
                      outputTab === tab
                        ? "bg-zinc-800 text-white"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {tab === "yaml"
                      ? "intent.yaml"
                      : tab === "markdown"
                        ? "Spec (.md)"
                        : tab === "pytest"
                          ? "Pytest (.py)"
                          : "Vitest (.ts)"}
                  </button>
                ))}
              </div>
              <div className="flex gap-1.5">
                <button
                  onClick={handleDownloadActiveOutput}
                  className="text-xs px-2.5 py-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700"
                >
                  Download
                </button>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(outputText);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                  className="text-xs px-3 py-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700"
                >
                  {copied ? "Copied!" : "Copy"}
                </button>
              </div>
            </div>

            <pre className="flex-1 min-h-[460px] bg-zinc-950 border border-zinc-800 rounded-lg p-4 font-mono text-xs text-zinc-300 overflow-auto whitespace-pre-wrap">
              {outputText}
            </pre>
          </div>
        </div>
          </>
        )}
      </div>

      {!isRealProjectMode && (
        <StudioWalkthrough
          active={walkthroughActive && studioMode === "builder"}
          state={{
            phase,
            editMode,
            issueCount: issues.length,
            hasActiveIssue: Boolean(activeIssue),
            bindingCount: bindings.length,
            assertionCount: assertions.length,
            invariantCount: invariants.length,
            isDemoTemplate: Boolean(activeDemoTemplate),
            proxyConfigured: Boolean(proxyStatus?.configured),
          }}
          onDismiss={dismissWalkthrough}
          onGoToPhase={setPhase}
          onTriggerLint={() => void handleLint()}
          onEnsureDemoLoaded={() => {
            if (!activeDemoTemplate) {
              loadTemplate(TEMPLATES[0]);
            }
          }}
          onStartBlankSpec={startBlankSpec}
        />
      )}
    </div>
  );
}
