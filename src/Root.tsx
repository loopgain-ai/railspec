import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { type StudioPhase } from "./mcp/useMcpAppBridge";
import { LandingPage } from "./components/LandingPage";
import {
  DOC_SECTIONS,
  type DocSectionId,
  VALID_DOC_SECTIONS,
} from "./components/docsMeta";

const StudioApp = lazy(() => import("./App"));
const DocsPage = lazy(() => import("./components/DocsPage"));

type RouteState = {
  view: "landing" | "studio" | "docs";
  phase?: StudioPhase;
  docSection?: DocSectionId;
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
  if (pathname === "/docs" || pathname.startsWith("/docs/")) {
    const slug = pathname.slice("/docs".length).replace(/^\/+/, "") as DocSectionId;
    const docSection = VALID_DOC_SECTIONS.has(slug) ? slug : "overview";
    return { view: "docs", docSection };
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
    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    const description = document.querySelector<HTMLMetaElement>(
      'meta[name="description"]'
    );

    if (route.view === "studio") {
      document.title = "RailSpec Studio · Interactive Executable Intent Workbench";
      if (canonical) canonical.href = "https://railspec.dev/studio";
      if (description) {
        description.content =
          "Interactive RailSpec Studio — lint ambiguous natural language into typed bindings, probe edge cases, simulate deterministic MCP guardrails, and inspect the spatial canvas.";
      }
      return;
    }

    if (route.view === "docs") {
      const activeSection =
        DOC_SECTIONS.find((s) => s.id === route.docSection) ?? DOC_SECTIONS[0];
      document.title = `${activeSection.title} · RailSpec Docs`;
      if (canonical) {
        canonical.href =
          activeSection.id === "overview"
            ? "https://railspec.dev/docs"
            : `https://railspec.dev/docs/${activeSection.id}`;
      }
      if (description) {
        description.content = activeSection.summary;
      }
      return;
    }

    document.title =
      "RailSpec · Executable Intent & Deterministic MCP Guardrails";
    if (canonical) canonical.href = "https://railspec.dev/";
    if (description) {
      description.content =
        "RailSpec — Executable Intent Studio & deterministic MCP guardrails. Turn AGENTS.md rules into contracts coding agents can't skip: tests, guardrails & CI drift.";
    }
  }, [route.view, route.docSection]);

  const openStudio = useCallback((phase?: StudioPhase) => {
    const nextUrl = phase ? `/studio?phase=${phase}` : "/studio";
    window.history.pushState({}, "", nextUrl);
    setRoute({ view: "studio", phase });
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  const openDocs = useCallback((section: DocSectionId = "overview") => {
    const nextUrl = section === "overview" ? "/docs" : `/docs/${section}`;
    window.history.pushState({}, "", nextUrl);
    setRoute({ view: "docs", docSection: section });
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

  if (route.view === "docs") {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen bg-zinc-950 text-zinc-300 flex items-center justify-center font-mono text-sm">
            Loading RailSpec Docs...
          </div>
        }
      >
        <DocsPage
          section={route.docSection ?? "overview"}
          onSelectSection={openDocs}
          onBackToHome={backToHome}
          onOpenStudio={openStudio}
        />
      </Suspense>
    );
  }

  return <LandingPage onOpenStudio={openStudio} onOpenDocs={openDocs} />;
}
