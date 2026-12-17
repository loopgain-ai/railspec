import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { type StudioPhase } from "./mcp/useMcpAppBridge";
import { LandingPage } from "./components/LandingPage";

const StudioApp = lazy(() => import("./App"));

type RouteState = {
  view: "landing" | "studio";
  phase?: StudioPhase;
};

const VALID_PHASES = new Set<StudioPhase>(["p1", "p2", "p3", "p4", "p5"]);

function readRouteFromLocation(): RouteState {
  if (typeof window === "undefined") return { view: "landing" };
  const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
  if (pathname === "/studio" || pathname.startsWith("/studio/")) {
    const params = new URLSearchParams(window.location.search);
    const rawPhase = params.get("phase") as StudioPhase | null;
    const phase =
      rawPhase && VALID_PHASES.has(rawPhase) ? rawPhase : undefined;
    return { view: "studio", phase };
  }
  return { view: "landing" };
}

export function Root() {
  const [route, setRoute] = useState<RouteState>(() => readRouteFromLocation());

  useEffect(() => {
    const onPopState = () => setRoute(readRouteFromLocation());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const isStudio = route.view === "studio";
    document.title = isStudio
      ? "RailSpec Studio · Interactive Executable Intent Workbench"
      : "RailSpec · Executable Intent & Deterministic MCP Guardrails";

    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (canonical) {
      canonical.href = isStudio
        ? "https://railspec.dev/studio"
        : "https://railspec.dev/";
    }

    const description = document.querySelector<HTMLMetaElement>(
      'meta[name="description"]'
    );
    if (description) {
      description.content = isStudio
        ? "Interactive RailSpec Studio — lint ambiguous natural language into typed bindings, probe edge cases, simulate deterministic MCP guardrails, and inspect the spatial canvas."
        : "RailSpec — Executable Intent Studio & deterministic MCP guardrails. Turn AGENTS.md rules into contracts coding agents can't skip: tests, guardrails & CI drift.";
    }
  }, [route.view]);

  const openStudio = useCallback((phase?: StudioPhase) => {
    const nextUrl = phase ? `/studio?phase=${phase}` : "/studio";
    window.history.pushState({}, "", nextUrl);
    setRoute({ view: "studio", phase });
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  const backToHome = useCallback(() => {
    window.history.pushState({}, "", "/");
    setRoute({ view: "landing" });
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  if (route.view === "studio") {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen bg-zinc-950 text-zinc-300 flex items-center justify-center font-mono text-sm">
            Loading RailSpec Studio...
          </div>
        }
      >
        <StudioApp onBackToHome={backToHome} initialPhase={route.phase} />
      </Suspense>
    );
  }

  return <LandingPage onOpenStudio={openStudio} />;
}
