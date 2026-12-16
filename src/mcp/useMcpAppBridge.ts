import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import {
  type AmbiguityIssue,
  AmbiguityIssueSchema,
  type FinalAuditResult,
  FinalAuditResultSchema,
  type IntentGraph,
  IntentGraphSchema,
  type RecentWorkspaceEntry,
  RecentWorkspaceEntrySchema,
  type SuggestedInvariant,
  SuggestedInvariantSchema,
  type WorkspaceSpecEntry,
  WorkspaceSpecEntrySchema,
} from "../ir/schema";
import {
  type EpisodeStatusSnapshot,
  EpisodeStatusSnapshotSchema,
} from "../ir/contract";
import {
  type CounterexampleCase,
  CounterexampleCaseSchema,
} from "../engine/counterexamples";
import { type DriftFinding, type DriftReport } from "../engine/drift";

export type StudioPhase = "p1" | "p2" | "p3" | "p4" | "p5";

export type HydrationSource = "tool_result" | "poll" | "switch";

export interface McpToolHydration {
  graph: IntentGraph;
  specPath: string | null;
  workspaceRoot?: string | null;
  initialized?: boolean;
  source?: HydrationSource;
  phase?: StudioPhase;
  issues?: AmbiguityIssue[];
  counterexamples?: CounterexampleCase[];
  suggestedInvariants?: SuggestedInvariant[];
  finalAudit?: FinalAuditResult | null;
  latestEpisode?: EpisodeStatusSnapshot | null;
  availableSpecs?: WorkspaceSpecEntry[];
  recentWorkspaces?: RecentWorkspaceEntry[];
}

export type StudioDisplayMode = "inline" | "fullscreen" | "pip";

interface LocalStudioBootstrap {
  token: string;
}

declare global {
  interface Window {
    __RAILSPEC_LOCAL_STUDIO__?: LocalStudioBootstrap;
  }
}

export interface McpAppBridge {
  isEmbedded: boolean;
  isConnected: boolean;
  connectionMode: "mcp-app" | "local-studio" | null;
  displayMode: StudioDisplayMode | null;
  canToggleFullscreen: boolean;
  toggleFullscreen: () => Promise<boolean>;
  initialized: boolean;
  isLocked: boolean;
  openedViaEntrypoint: boolean;
  workspaceRoot: string | null;
  specPath: string | null;
  availableSpecs: WorkspaceSpecEntry[];
  recentWorkspaces: RecentWorkspaceEntry[];
  canCallServerTools: boolean;
  canSendMessage: boolean;
  canUpdateContext: boolean;
  saveGraphToServer: (graph: IntentGraph) => Promise<boolean>;
  refreshFromServer: (force?: boolean) => Promise<boolean>;
  switchSpec: (targetSpecPath: string) => Promise<boolean>;
  syncCurrentRepo: () => Promise<boolean>;
  sendSpecToChat: (markdownSpec: string, specId: string) => Promise<boolean>;
  attachSpecToContext: (yamlText: string, specId: string) => Promise<boolean>;
  requestNewFeatureSpec: (featureBrief?: string) => Promise<boolean>;
  requestRepoSpec: (hasExistingRepoSpec: boolean) => Promise<boolean>;
  requestHostLint: (graph: IntentGraph) => Promise<boolean>;
  requestHostCounterexamples: (graph: IntentGraph) => Promise<boolean>;
  requestHostGuardrails: (graph: IntentGraph) => Promise<boolean>;
  requestHostDriftAudit: (
    graph: IntentGraph,
    report: DriftReport
  ) => Promise<boolean>;
  askAgentAboutIssue: (
    graph: IntentGraph,
    issue: AmbiguityIssue,
    question?: string
  ) => Promise<boolean>;
  askAgentAboutCounterexample: (
    graph: IntentGraph,
    item: CounterexampleCase,
    question?: string
  ) => Promise<boolean>;
  askAgentAboutGuardrail: (
    graph: IntentGraph,
    item: SuggestedInvariant,
    question?: string
  ) => Promise<boolean>;
  askAgentToResolveDrift: (
    graph: IntentGraph,
    finding: DriftFinding,
    note?: string
  ) => Promise<boolean>;
}

function detectEmbeddedHost(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.parent !== window;
  } catch {
    return true;
  }
}

function getLocalStudioBootstrap(): LocalStudioBootstrap | null {
  if (typeof window === "undefined") return null;
  const boot = window.__RAILSPEC_LOCAL_STUDIO__;
  if (boot && typeof boot.token === "string" && boot.token.trim()) {
    return boot;
  }
  return null;
}

function parseStudioPayload(
  sc:
    | {
        initialized?: boolean;
        workspaceRoot?: string | null;
        graph?: unknown;
        yaml?: string;
        specPath?: string | null;
        phase?: string;
        issues?: unknown[];
        counterexamples?: unknown[];
        suggestedInvariants?: unknown[];
        finalAudit?: unknown;
        latestEpisode?: unknown;
        availableSpecs?: unknown[];
        recentWorkspaces?: unknown[];
        stateVersion?: number;
      }
    | undefined,
  fallbackSpecPath: string | null = null
): { hydration: McpToolHydration; signature: string } | null {
  if (!sc?.graph) return null;
  const parsed = IntentGraphSchema.safeParse(sc.graph);
  if (!parsed.success) return null;

  const nextSpecPath =
    sc.specPath === null
      ? null
      : typeof sc.specPath === "string"
        ? sc.specPath
        : fallbackSpecPath;
  const nextWorkspaceRoot =
    typeof sc.workspaceRoot === "string" ? sc.workspaceRoot : null;
  const nextInitialized =
    typeof sc.initialized === "boolean"
      ? sc.initialized
      : Boolean(nextSpecPath);
  const validPhase =
    sc.phase === "p1" ||
    sc.phase === "p2" ||
    sc.phase === "p3" ||
    sc.phase === "p4" ||
    sc.phase === "p5"
      ? sc.phase
      : undefined;

  let parsedIssues: AmbiguityIssue[] | undefined;
  if (Array.isArray(sc.issues)) {
    const rawText = parsed.data.intent?.raw ?? "";
    parsedIssues = [];
    for (const item of sc.issues) {
      const check = AmbiguityIssueSchema.safeParse(item);
      if (!check.success) continue;
      const start =
        typeof (item as { start?: unknown }).start === "number"
          ? (item as { start: number }).start
          : rawText.indexOf(check.data.phrase);
      if (start < 0) continue;
      const end =
        typeof (item as { end?: unknown }).end === "number"
          ? (item as { end: number }).end
          : start + check.data.phrase.length;
      const sortedSuggestions = [...check.data.suggestions].sort((a, b) => {
        const aRec = Boolean(a.recommended) || /\(recommended\)/i.test(a.label);
        const bRec = Boolean(b.recommended) || /\(recommended\)/i.test(b.label);
        return Number(bRec) - Number(aRec);
      });
      parsedIssues.push({
        ...check.data,
        suggestions: sortedSuggestions,
        start,
        end,
      });
    }
  }

  let parsedCounterexamples: CounterexampleCase[] | undefined;
  if (Array.isArray(sc.counterexamples)) {
    parsedCounterexamples = [];
    for (const item of sc.counterexamples) {
      const check = CounterexampleCaseSchema.safeParse(item);
      if (check.success) parsedCounterexamples.push(check.data);
    }
  }

  let parsedSuggestedInvariants: SuggestedInvariant[] | undefined;
  if (Array.isArray(sc.suggestedInvariants)) {
    parsedSuggestedInvariants = [];
    for (const item of sc.suggestedInvariants) {
      const check = SuggestedInvariantSchema.safeParse(item);
      if (check.success) parsedSuggestedInvariants.push(check.data);
    }
  }

  let parsedFinalAudit: FinalAuditResult | null | undefined;
  if (sc.finalAudit === null) {
    parsedFinalAudit = null;
  } else if (sc.finalAudit && typeof sc.finalAudit === "object") {
    const check = FinalAuditResultSchema.safeParse(sc.finalAudit);
    if (check.success) parsedFinalAudit = check.data;
  }

  let parsedLatestEpisode: EpisodeStatusSnapshot | null | undefined;
  if (sc.latestEpisode === null) {
    parsedLatestEpisode = null;
  } else if (sc.latestEpisode && typeof sc.latestEpisode === "object") {
    const check = EpisodeStatusSnapshotSchema.safeParse(sc.latestEpisode);
    if (check.success) parsedLatestEpisode = check.data;
  }

  let parsedAvailableSpecs: WorkspaceSpecEntry[] | undefined;
  if (Array.isArray(sc.availableSpecs)) {
    parsedAvailableSpecs = [];
    for (const item of sc.availableSpecs) {
      const check = WorkspaceSpecEntrySchema.safeParse(item);
      if (check.success) parsedAvailableSpecs.push(check.data);
    }
  }

  let parsedRecentWorkspaces: RecentWorkspaceEntry[] | undefined;
  if (Array.isArray(sc.recentWorkspaces)) {
    parsedRecentWorkspaces = [];
    for (const item of sc.recentWorkspaces) {
      const check = RecentWorkspaceEntrySchema.safeParse(item);
      if (check.success) parsedRecentWorkspaces.push(check.data);
    }
  }

  const signature = JSON.stringify({
    initialized: nextInitialized,
    workspaceRoot: nextWorkspaceRoot,
    specPath: nextSpecPath,
    yaml: sc.yaml ?? null,
    stateVersion: sc.stateVersion ?? null,
    issues: parsedIssues ?? [],
    counterexamples: parsedCounterexamples ?? [],
    suggestedInvariants: parsedSuggestedInvariants ?? [],
    finalAudit: parsedFinalAudit ?? null,
    latestEpisode: parsedLatestEpisode ?? null,
    availableSpecs: parsedAvailableSpecs ?? [],
    recentWorkspaces: parsedRecentWorkspaces ?? [],
  });

  return {
    hydration: {
      graph: parsed.data,
      specPath: nextSpecPath,
      workspaceRoot: nextWorkspaceRoot,
      initialized: nextInitialized,
      phase: validPhase,
      issues: parsedIssues,
      counterexamples: parsedCounterexamples,
      suggestedInvariants: parsedSuggestedInvariants,
      finalAudit: parsedFinalAudit,
      latestEpisode: parsedLatestEpisode,
      availableSpecs: parsedAvailableSpecs,
      recentWorkspaces: parsedRecentWorkspaces,
    },
    signature,
  };
}

export function resolvePinnedPollTarget(
  targetSpecPath: string | undefined,
  pinnedSpecPath: string | null,
  pinnedWorkspaceRoot: string | null
): string | undefined {
  if (targetSpecPath && targetSpecPath.trim()) {
    return targetSpecPath.trim();
  }
  if (pinnedSpecPath && pinnedSpecPath.trim()) {
    return pinnedSpecPath.trim();
  }
  if (pinnedWorkspaceRoot && pinnedWorkspaceRoot.trim()) {
    return `${pinnedWorkspaceRoot.trim().replace(/[\\/]+$/, "")}/intent.yaml`;
  }
  return undefined;
}

export function useMcpAppBridge(
  onHydrate: (payload: McpToolHydration) => void
): McpAppBridge {
  const isEmbedded = detectEmbeddedHost();
  const localStudio = !isEmbedded ? getLocalStudioBootstrap() : null;
  const appRef = useRef<App | null>(null);
  const onHydrateRef = useRef(onHydrate);
  const lastSigRef = useRef<string | null>(null);
  const lastYamlRef = useRef<string | null>(null);
  const specPathRef = useRef<string | null>(null);
  const pinnedSpecPathRef = useRef<string | null>(null);
  const pinnedWorkspaceRootRef = useRef<string | null>(null);
  const hydrationSeqRef = useRef(0);
  const refreshingRef = useRef(false);
  const savingRef = useRef(false);
  onHydrateRef.current = onHydrate;

  const [isConnected, setIsConnected] = useState(Boolean(localStudio));
  const [connectionMode, setConnectionMode] = useState<
    "mcp-app" | "local-studio" | null
  >(localStudio ? "local-studio" : null);
  const [displayMode, setDisplayMode] = useState<StudioDisplayMode | null>(null);
  const [availableDisplayModes, setAvailableDisplayModes] = useState<string[]>(
    []
  );
  const [initialized, setInitialized] = useState(true);
  const [isLocked, setIsLocked] = useState(false);
  const [openedViaEntrypoint, setOpenedViaEntrypoint] = useState(false);
  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(null);
  const [specPath, setSpecPath] = useState<string | null>(null);
  const [availableSpecs, setAvailableSpecs] = useState<WorkspaceSpecEntry[]>(
    []
  );
  const [recentWorkspaces, setRecentWorkspaces] = useState<
    RecentWorkspaceEntry[]
  >([]);
  const [canCallServerTools, setCanCallServerTools] = useState(
    Boolean(localStudio)
  );
  const [canSendMessage, setCanSendMessage] = useState(false);
  const [canUpdateContext, setCanUpdateContext] = useState(false);

  useEffect(() => {
    if (!isEmbedded) return;

    let cancelled = false;
    const app = new App(
      { name: "RailSpec", version: "0.1.0" },
      {},
      { autoResize: true }
    );
    appRef.current = app;

    app.ontoolinput = (params) => {
      if (cancelled) return;
      const args = (params?.arguments ?? {}) as { specPath?: unknown };
      if (typeof args.specPath === "string" && args.specPath.trim()) {
        pinnedSpecPathRef.current = args.specPath.trim();
        pinnedWorkspaceRootRef.current = null;
        setIsLocked(true);
        setOpenedViaEntrypoint(false);
      } else {
        // Entrypoint launch `{}`: clear until the imminent ontoolresult hydrates and locks this pane
        pinnedSpecPathRef.current = null;
        pinnedWorkspaceRootRef.current = null;
        setIsLocked(false);
        setOpenedViaEntrypoint(true);
      }
    };

    app.ontoolresult = (result) => {
      if (cancelled) return;
      const sc = result.structuredContent as
        | {
            initialized?: boolean;
            workspaceRoot?: string | null;
            graph?: unknown;
            yaml?: string;
            specPath?: string | null;
            phase?: string;
            issues?: unknown[];
            counterexamples?: unknown[];
            suggestedInvariants?: unknown[];
            finalAudit?: unknown;
            availableSpecs?: unknown[];
            recentWorkspaces?: unknown[];
            stateVersion?: number;
          }
        | undefined;
      const parsedPayload = parseStudioPayload(sc);
      if (!parsedPayload) return;
      hydrationSeqRef.current += 1;
      if (typeof sc?.yaml === "string") {
        lastYamlRef.current = sc.yaml;
      }
      lastSigRef.current = parsedPayload.signature;
      const hydratedSpecPath = parsedPayload.hydration.specPath;
      const hydratedWorkspaceRoot = parsedPayload.hydration.workspaceRoot ?? null;
      specPathRef.current = hydratedSpecPath;
      // Lock this pane instance to the hydrated spec/workspace so background polls never jump across worktrees or projects
      if (hydratedSpecPath) {
        pinnedSpecPathRef.current = hydratedSpecPath;
        pinnedWorkspaceRootRef.current = hydratedWorkspaceRoot;
        setIsLocked(true);
      } else if (hydratedWorkspaceRoot) {
        pinnedSpecPathRef.current = null;
        pinnedWorkspaceRootRef.current = hydratedWorkspaceRoot;
        setIsLocked(true);
      }
      setSpecPath(hydratedSpecPath);
      setWorkspaceRoot(hydratedWorkspaceRoot);
      setInitialized(parsedPayload.hydration.initialized ?? true);
      if (parsedPayload.hydration.availableSpecs) {
        setAvailableSpecs(parsedPayload.hydration.availableSpecs);
      }
      if (parsedPayload.hydration.recentWorkspaces) {
        setRecentWorkspaces(parsedPayload.hydration.recentWorkspaces);
      }
      onHydrateRef.current({
        ...parsedPayload.hydration,
        source: "tool_result",
      });
    };

    app.onhostcontextchanged = (ctx) => {
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      if (
        ctx.displayMode === "inline" ||
        ctx.displayMode === "fullscreen" ||
        ctx.displayMode === "pip"
      ) {
        setDisplayMode(ctx.displayMode);
      }
      if (Array.isArray(ctx.availableDisplayModes)) {
        setAvailableDisplayModes(ctx.availableDisplayModes);
      }
    };

    (async () => {
      try {
        await app.connect();
        if (cancelled) return;

        const ctx = app.getHostContext();
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables) {
          applyHostStyleVariables(ctx.styles.variables);
        }
        if (
          ctx?.displayMode === "inline" ||
          ctx?.displayMode === "fullscreen" ||
          ctx?.displayMode === "pip"
        ) {
          setDisplayMode(ctx.displayMode);
        }
        if (Array.isArray(ctx?.availableDisplayModes)) {
          setAvailableDisplayModes(ctx.availableDisplayModes);
        }

        const caps = app.getHostCapabilities();
        setCanCallServerTools(Boolean(caps?.serverTools));
        setCanSendMessage(Boolean(caps?.message));
        setCanUpdateContext(Boolean(caps?.updateModelContext));
        setConnectionMode("mcp-app");
        setIsConnected(true);
      } catch {
        // Standalone iframe without MCP host bridge — fall back cleanly
      }
    })();

    return () => {
      cancelled = true;
      appRef.current = null;
    };
  }, [isEmbedded]);

  const sendUserText = useCallback(
    async (text: string): Promise<boolean> => {
      const app = appRef.current;
      if (!app || !isConnected || !canSendMessage) return false;
      try {
        const res = await app.sendMessage({
          role: "user",
          content: [{ type: "text", text }],
        });
        return !res.isError;
      } catch {
        return false;
      }
    },
    [isConnected, canSendMessage]
  );

  const canToggleFullscreen =
    connectionMode === "mcp-app" &&
    availableDisplayModes.includes("fullscreen") &&
    availableDisplayModes.includes("inline");

  const toggleFullscreen = useCallback(async (): Promise<boolean> => {
    const app = appRef.current;
    if (!app || !isConnected || !canToggleFullscreen) return false;
    const nextMode: StudioDisplayMode =
      displayMode === "fullscreen" ? "inline" : "fullscreen";
    try {
      const res = await app.requestDisplayMode({ mode: nextMode });
      if (
        res.mode === "inline" ||
        res.mode === "fullscreen" ||
        res.mode === "pip"
      ) {
        setDisplayMode(res.mode);
      }
      return true;
    } catch {
      return false;
    }
  }, [isConnected, canToggleFullscreen, displayMode]);

  const saveGraphToServer = useCallback(
    async (graph: IntentGraph): Promise<boolean> => {
      const app = appRef.current;
      const isLocal = connectionMode === "local-studio" && Boolean(localStudio);
      if (!isConnected || !canCallServerTools || (!app && !isLocal)) {
        return false;
      }
      savingRef.current = true;
      hydrationSeqRef.current += 1;
      const targetSpecPath = specPathRef.current;
      try {
        let isError = false;
        let sc:
          | {
              graph?: unknown;
              yaml?: string;
              specPath?: string | null;
              issues?: unknown[];
              counterexamples?: unknown[];
              suggestedInvariants?: unknown[];
              finalAudit?: unknown;
              availableSpecs?: unknown[];
              recentWorkspaces?: unknown[];
              stateVersion?: number;
            }
          | undefined;

        if (isLocal && localStudio) {
          const response = await fetch("/api/studio/write", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-RailSpec-Token": localStudio.token,
            },
            body: JSON.stringify({
              graph,
              ...(targetSpecPath ? { specPath: targetSpecPath } : {}),
            }),
          });
          isError = !response.ok;
          if (response.ok) {
            sc = (await response.json()) as typeof sc;
          }
        } else if (app) {
          const res = await app.callServerTool({
            name: "intent_write",
            arguments: {
              graph,
              ...(targetSpecPath ? { specPath: targetSpecPath } : {}),
            },
          });
          isError = Boolean(res.isError);
          sc = res.structuredContent as typeof sc;
        }
        const parsedPayload = parseStudioPayload(sc, targetSpecPath);
        if (parsedPayload) {
          hydrationSeqRef.current += 1;
          lastSigRef.current = parsedPayload.signature;
          if (parsedPayload.hydration.specPath !== specPathRef.current) {
            specPathRef.current = parsedPayload.hydration.specPath;
            setSpecPath(parsedPayload.hydration.specPath);
          }
          if (parsedPayload.hydration.specPath) {
            pinnedSpecPathRef.current = parsedPayload.hydration.specPath;
            pinnedWorkspaceRootRef.current =
              parsedPayload.hydration.workspaceRoot ??
              pinnedWorkspaceRootRef.current;
            setIsLocked(true);
          }
          if (parsedPayload.hydration.availableSpecs) {
            setAvailableSpecs(parsedPayload.hydration.availableSpecs);
          }
          if (parsedPayload.hydration.recentWorkspaces) {
            setRecentWorkspaces(parsedPayload.hydration.recentWorkspaces);
          }
        }
        if (typeof sc?.yaml === "string") {
          lastYamlRef.current = sc.yaml;
        }
        return !isError;
      } catch {
        return false;
      } finally {
        savingRef.current = false;
      }
    },
    [isConnected, canCallServerTools, connectionMode, localStudio]
  );

  const refreshFromServer = useCallback(
    async (force = false, targetSpecPath?: string): Promise<boolean> => {
      const app = appRef.current;
      const isLocal = connectionMode === "local-studio" && Boolean(localStudio);
      if (
        !isConnected ||
        !canCallServerTools ||
        (!app && !isLocal) ||
        refreshingRef.current ||
        (!force && savingRef.current)
      ) {
        return false;
      }
      refreshingRef.current = true;
      const startSeq = hydrationSeqRef.current;
      try {
        if (targetSpecPath) {
          pinnedSpecPathRef.current = targetSpecPath;
          pinnedWorkspaceRootRef.current = null;
          setIsLocked(true);
          setOpenedViaEntrypoint(false);
        }
        const requestedPath = resolvePinnedPollTarget(
          targetSpecPath,
          pinnedSpecPathRef.current,
          pinnedWorkspaceRootRef.current
        );

        let sc:
          | {
              initialized?: boolean;
              workspaceRoot?: string | null;
              graph?: unknown;
              yaml?: string;
              specPath?: string | null;
              issues?: unknown[];
              counterexamples?: unknown[];
              suggestedInvariants?: unknown[];
              finalAudit?: unknown;
              availableSpecs?: unknown[];
              recentWorkspaces?: unknown[];
              stateVersion?: number;
            }
          | undefined;

        if (isLocal && localStudio) {
          const qs = requestedPath
            ? `?specPath=${encodeURIComponent(requestedPath)}`
            : "";
          const response = await fetch(`/api/studio/read${qs}`, {
            headers: {
              "X-RailSpec-Token": localStudio.token,
            },
          });
          if (!response.ok) return false;
          sc = (await response.json()) as typeof sc;
        } else if (app) {
          const res = await app.callServerTool({
            name: "intent_read",
            arguments: requestedPath
              ? {
                  specPath: requestedPath,
                  ...(targetSpecPath ? { activate: true } : {}),
                }
              : {},
          });
          if (res.isError) return false;
          sc = res.structuredContent as typeof sc;
        }
        // Discard stale background poll if a newer ontoolresult or local save arrived while in flight
        if (!force && hydrationSeqRef.current !== startSeq) {
          return false;
        }
        const parsedPayload = parseStudioPayload(sc, requestedPath ?? null);
        if (!parsedPayload) return false;
        if (!force && lastSigRef.current === parsedPayload.signature) {
          return false;
        }
        if (typeof sc?.yaml === "string") {
          lastYamlRef.current = sc.yaml;
        }
        lastSigRef.current = parsedPayload.signature;
        const nextSpecPath = parsedPayload.hydration.specPath;
        const nextWorkspaceRoot = parsedPayload.hydration.workspaceRoot ?? null;
        if (nextSpecPath !== specPathRef.current) {
          specPathRef.current = nextSpecPath;
          setSpecPath(nextSpecPath);
        }
        if (nextSpecPath) {
          pinnedSpecPathRef.current = nextSpecPath;
          pinnedWorkspaceRootRef.current = nextWorkspaceRoot;
          setIsLocked(true);
        } else if (nextWorkspaceRoot) {
          pinnedSpecPathRef.current = null;
          pinnedWorkspaceRootRef.current = nextWorkspaceRoot;
          setIsLocked(true);
        }
        setWorkspaceRoot(nextWorkspaceRoot);
        setInitialized(parsedPayload.hydration.initialized ?? true);
        if (parsedPayload.hydration.availableSpecs) {
          setAvailableSpecs(parsedPayload.hydration.availableSpecs);
        }
        if (parsedPayload.hydration.recentWorkspaces) {
          setRecentWorkspaces(parsedPayload.hydration.recentWorkspaces);
        }
        onHydrateRef.current({
          ...parsedPayload.hydration,
          source: targetSpecPath ? "switch" : "poll",
          phase: targetSpecPath ? "p1" : undefined,
        });
        return true;
      } catch {
        return false;
      } finally {
        refreshingRef.current = false;
      }
    },
    [isConnected, canCallServerTools, connectionMode, localStudio]
  );

  const switchSpec = useCallback(
    (targetSpecPath: string) => refreshFromServer(true, targetSpecPath),
    [refreshFromServer]
  );

  const syncCurrentRepo = useCallback(
    () =>
      sendUserText(
        `Open RailSpec Studio for THIS conversation's workspace repo: check if \`intent.yaml\` exists in the current workspace root and call \`intent_open_studio(specPath: "<current-workspace>/intent.yaml", phase: "p1")\` (or let me know if I should initialize one first).`
      ),
    [sendUserText]
  );

  useEffect(() => {
    if (!isConnected || !canCallServerTools) return;
    if (connectionMode === "local-studio") {
      void refreshFromServer(true);
    }
    const handleFocus = () => {
      void refreshFromServer(false);
    };
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        void refreshFromServer(false);
      }
    };
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);

    // Gentle live-sync poll while Studio is visible alongside chat (skips when user is typing in an input)
    const interval = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === "INPUT" || activeTag === "TEXTAREA") return;
      void refreshFromServer(false);
    }, 2500);

    return () => {
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.clearInterval(interval);
    };
  }, [isConnected, canCallServerTools, connectionMode, refreshFromServer]);

  const sendSpecToChat = useCallback(
    (markdownSpec: string, specId: string) =>
      sendUserText(
        `Implement and verify this locked RailSpec (\`${specId}\`):\n\n${markdownSpec}`
      ),
    [sendUserText]
  );

  const attachSpecToContext = useCallback(
    async (yamlText: string, specId: string): Promise<boolean> => {
      const app = appRef.current;
      if (!app || !isConnected || !canUpdateContext) return false;
      try {
        await app.updateModelContext({
          content: [
            {
              type: "text",
              text: `# Active RailSpec IR (${specId})\n\`\`\`yaml\n${yamlText}\n\`\`\``,
            },
          ],
        });
        return true;
      } catch {
        return false;
      }
    },
    [isConnected, canUpdateContext]
  );

  const requestHostLint = useCallback(
    (graph: IntentGraph) => {
      const pathArg = specPathRef.current
        ? `specPath: ${JSON.stringify(specPathRef.current)}, `
        : "";
      return sendUserText(
        `Run RailSpec Phase 1 (Typed NL) on spec \`${graph.id}\`${specPathRef.current ? ` (\`${specPathRef.current}\`)` : ""}:\n\n> ${graph.intent?.raw ?? ""}\n\nInspect workspace schemas, exhaustively identify EVERY ambiguous phrase in \`intent.raw\` (vague adjectives, undefined thresholds, ambiguous entities/scopes, or unspecified actions — as many as are genuinely ambiguous, without capping at 3–5), with 2–3 plain-English suggestions each (mark the single best/safest suggestion for each phrase with \`recommended: true\` and an optional brief \`rationale\`). Self-check the entire intent before returning so no ambiguous wording is left unbound, then push them directly into the side pane via \`intent_open_studio(${pathArg}phase: "p1", issues: [...])\` so I can click and bind them visually.`
      );
    },
    [sendUserText]
  );

  const requestHostCounterexamples = useCallback(
    (graph: IntentGraph) => {
      const pathArg = specPathRef.current
        ? `specPath: ${JSON.stringify(specPathRef.current)}, `
        : "";
      const lockedNote =
        graph.assertions.length > 0
          ? `, ${graph.assertions.length} already locked assertions—skip duplicates and focus on uncovered gaps`
          : "";
      return sendUserText(
        `Run RailSpec Phase 2 (Edge-Case Counterexamples) on spec \`${graph.id}\`${specPathRef.current ? ` (\`${specPathRef.current}\`)` : ""} (${graph.bindings.length} bindings${lockedNote}). Inspect \`intent_read\` and relevant workspace code/schemas, then generate all concrete edge-case scenarios required to thoroughly cover every binding, boundary condition, failure mode, and interaction in this spec — as many as are genuinely needed rather than stopping at a fixed count. Ensure at least 1–2 scenarios per binding plus cross-binding interactions, sweeping all relevant failure modes: boundary/off-by-one values, null/empty/malformed inputs, retries/idempotency/duplicates, concurrency/stale state, timezone/currency/unit mismatches, permission/role bypasses, and partial/upstream failures. Set \`binding_id\` to the binding's id (e.g. \`bind-1\`), mark the safest/best option with \`recommended: true\` and a brief \`rationale\`, self-check that no binding or critical failure mode is left uncovered, and push them directly into the side pane via \`intent_open_studio(${pathArg}phase: "p2", counterexamples: [...])\` so I can pick each outcome visually.`
      );
    },
    [sendUserText]
  );

  const requestNewFeatureSpec = useCallback(
    (featureBrief?: string) => {
      const brief = featureBrief?.trim();
      return sendUserText(
        brief
          ? `Create a new per-feature RailSpec under \`specs/<feature>.intent.yaml\` for: ${brief}\n\nInspect existing workspace schemas, seed the feature spec via \`intent_write\`, identify ambiguous phrases with 2–3 plain-English suggestions each (mark the best option with \`recommended: true\`), and open it in the side pane via \`intent_open_studio(phase: "p1", specPath: ..., issues: [...])\`.`
          : `I want to create a new per-feature RailSpec under \`specs/<feature>.intent.yaml\`. Ask me what feature I'm building (or suggest one), then inspect workspace schemas, seed the spec via \`intent_write\`, and open it in the side pane via \`intent_open_studio(phase: "p1", specPath: ..., issues: [...])\`.`
      );
    },
    [sendUserText]
  );

  const requestRepoSpec = useCallback(
    (hasExistingRepoSpec: boolean) =>
      sendUserText(
        hasExistingRepoSpec
          ? `Inspect this repository's schemas, architecture, and docs, refresh the repo-level \`intent.yaml\` if needed, and open it in the side pane via \`intent_open_studio(phase: "p1", specPath: ..., issues: [...])\`.`
          : `Create a repo-level \`intent.yaml\` at the repository root covering core domain contracts and baseline safety guardrails. Inspect real workspace schemas, write \`intent.yaml\` via \`intent_write\`, and open it in the side pane via \`intent_open_studio(phase: "p1", specPath: ..., issues: [...])\`.`
      ),
    [sendUserText]
  );

  const requestHostDriftAudit = useCallback(
    (graph: IntentGraph, report: DriftReport) => {
      const pathArg = specPathRef.current
        ? `specPath: ${JSON.stringify(specPathRef.current)}, `
        : "";
      const summary =
        report.findings.length > 0
          ? report.findings
              .map((f) => `- [${f.severity.toUpperCase()}] (${f.category}) ${f.message}`)
              .join("\n")
          : "- No Tier 1 structural drift detected.";
      return sendUserText(
        `Run a RailSpec Final Verification & Drift Audit (Tier 1 + Tier 2) on \`${graph.id}\`${specPathRef.current ? ` (\`${specPathRef.current}\`)` : ""}.\n\nTier 1 findings:\n${summary}\n\nPlease verify all four gates:\n1. Compare \`intent.yaml\` bindings, assertions, and docs against live workspace source code.\n2. Check runtime \`invariants[]\` against actual tool/hook payload keys (no silent bypasses or read-tool false positives).\n3. Confirm \`intent.yaml\` validation, drift checks, and locked assertions are enforced by automated tests.\n4. Run the project's test suite and report any failures or gaps.\n\nWhen finished, push the structured summary into Phase 5 via \`intent_open_studio(${pathArg}phase: "p5", finalAudit: { status, timestamp, summary, testsPassed, testsFailed, reportPath, gates: [...] })\` so the audit result is visible in Studio.`
      );
    },
    [sendUserText]
  );

  const askAgentAboutIssue = useCallback(
    (graph: IntentGraph, issue: AmbiguityIssue, question?: string) => {
      const optionsText = issue.suggestions
        .map((s, i) => {
          const isRec =
            Boolean(s.recommended) || /\(recommended\)/i.test(s.label);
          const cleanLabel = s.label
            .replace(/\s*\(recommended\)\s*/gi, " ")
            .trim();
          return `${i + 1}. **${cleanLabel}${isRec ? " (Recommended)" : ""}** (\`${s.type}\`${s.schema_ref ? ` · \`${s.schema_ref}\`` : ""}): ${s.definition}`;
        })
        .join("\n");
      const userPrompt =
        question?.trim() ||
        `Explain what these options mean for "${issue.phrase}" in plain English and how each one affects my codebase.`;
      return sendUserText(
        `[RailSpec Studio · Phase 1 · \`${graph.id}\`]\n` +
          `Currently resolving phrase: **"${issue.phrase}"**\n` +
          `Spec: > ${graph.intent?.raw ?? ""}\n` +
          `Why it's flagged: ${issue.reason}\n` +
          `Options shown:\n${optionsText}\n\n` +
          `Question: ${userPrompt}`
      );
    },
    [sendUserText]
  );

  const askAgentAboutCounterexample = useCallback(
    (graph: IntentGraph, item: CounterexampleCase, question?: string) => {
      const optionsText = item.options
        .map(
          (o, i) =>
            `${i + 1}. **${o.label}** -> \`${JSON.stringify(o.expected)}\``
        )
        .join("\n");
      const userPrompt =
        question?.trim() ||
        `Explain this edge case (${item.id}) in plain English and help me choose the right option for my codebase.`;
      return sendUserText(
        `[RailSpec Studio · Phase 2 · \`${graph.id}\`]\n` +
          `Currently reviewing edge case **${item.id}: ${item.scenario}**\n` +
          `Question shown: ${item.question}\n` +
          `Input: \`${JSON.stringify(item.input)}\`\n` +
          `Options shown:\n${optionsText}\n\n` +
          `Question: ${userPrompt}`
      );
    },
    [sendUserText]
  );

  const requestHostGuardrails = useCallback(
    (graph: IntentGraph) => {
      const pathArg = specPathRef.current
        ? `specPath: ${JSON.stringify(specPathRef.current)}, `
        : "";
      const activeNote =
        graph.invariants.length > 0
          ? `, ${graph.invariants.length} active invariants—skip duplicates and focus on uncovered risks`
          : "";
      return sendUserText(
        `Run RailSpec Phase 3 (Runtime Guardrails) on spec \`${graph.id}\`${specPathRef.current ? ` (\`${specPathRef.current}\`)` : ""} (${graph.bindings.length} bindings, ${graph.assertions.length} assertions${activeNote}). Inspect \`intent_read\` and the workspace's tools/hooks/code, then suggest all concrete, high-value deterministic invariants required to protect this codebase's workflows, files, tools, and boundaries — as many as are genuinely needed rather than stopping at a fixed count. Systematically check: destructive shell commands (using token-aware \`command !invokes '...'\` with \`tools: ["shell"]\`), protected/sensitive file paths & secrets (\`tools: ["file_write"]\`), destructive DB/API/external actions, batch/spend/rate caps, and environment-gated \`when:\` approval rules. Include plain-English \`label\`, \`rule\`, \`on_violation\`, canonical \`tools\` scope (portable across Antigravity, Claude Code, Codex, and Cursor without blocking reads), \`rationale\`, \`recommended: true\`, and sample \`test_tool\`/\`test_payload\`. Self-check that no side-effecting tool or spec boundary is left unguarded before pushing via \`intent_open_studio(${pathArg}phase: "p3", suggestedInvariants: [...])\` so I can click to add and test them visually.`
      );
    },
    [sendUserText]
  );

  const askAgentAboutGuardrail = useCallback(
    (graph: IntentGraph, item: SuggestedInvariant, question?: string) => {
      const userPrompt =
        question?.trim() ||
        `Explain what this guardrail ("${item.label}") protects against in plain English and whether I should enable it.`;
      return sendUserText(
        `[RailSpec Studio · Phase 3 · \`${graph.id}\`]\n` +
          `Currently reviewing suggested guardrail: **${item.label}**\n` +
          `Rule: \`${item.rule}\` (\`${item.on_violation}\`${item.required ? ", required: true" : ""})\n` +
          (item.rationale ? `Rationale: ${item.rationale}\n` : "") +
          `\nQuestion: ${userPrompt}`
      );
    },
    [sendUserText]
  );

  const askAgentToResolveDrift = useCallback(
    (graph: IntentGraph, finding: DriftFinding, note?: string) => {
      const userPrompt =
        note?.trim() ||
        "Resolve this drift finding cleanly (updating intent.yaml or workspace code as appropriate) and refresh RailSpec Studio.";
      return sendUserText(
        `[RailSpec Studio · Phase 5 Drift · \`${graph.id}\`]\n` +
          `Finding: **[${finding.severity.toUpperCase()}] (${finding.category}${finding.nodeId ? ` #${finding.nodeId}` : ""})** ${finding.message}\n` +
          `Suggested fix: ${finding.suggestion}\n\n` +
          `Instructions / question: ${userPrompt}`
      );
    },
    [sendUserText]
  );

  return useMemo(
    () => ({
      isEmbedded,
      isConnected,
      connectionMode,
      displayMode,
      canToggleFullscreen,
      toggleFullscreen,
      initialized,
      isLocked,
      openedViaEntrypoint,
      workspaceRoot,
      specPath,
      availableSpecs,
      recentWorkspaces,
      canCallServerTools,
      canSendMessage,
      canUpdateContext,
      saveGraphToServer,
      refreshFromServer,
      switchSpec,
      syncCurrentRepo,
      sendSpecToChat,
      attachSpecToContext,
      requestNewFeatureSpec,
      requestRepoSpec,
      requestHostLint,
      requestHostCounterexamples,
      requestHostGuardrails,
      requestHostDriftAudit,
      askAgentAboutIssue,
      askAgentAboutCounterexample,
      askAgentAboutGuardrail,
      askAgentToResolveDrift,
    }),
    [
      isEmbedded,
      isConnected,
      connectionMode,
      displayMode,
      canToggleFullscreen,
      toggleFullscreen,
      initialized,
      isLocked,
      openedViaEntrypoint,
      workspaceRoot,
      specPath,
      availableSpecs,
      recentWorkspaces,
      canCallServerTools,
      canSendMessage,
      canUpdateContext,
      saveGraphToServer,
      refreshFromServer,
      switchSpec,
      syncCurrentRepo,
      sendSpecToChat,
      attachSpecToContext,
      requestNewFeatureSpec,
      requestRepoSpec,
      requestHostLint,
      requestHostCounterexamples,
      requestHostGuardrails,
      requestHostDriftAudit,
      askAgentAboutIssue,
      askAgentAboutCounterexample,
      askAgentAboutGuardrail,
      askAgentToResolveDrift,
    ]
  );
}
