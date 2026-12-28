import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { type StudioPhase } from "./mcp/useMcpAppBridge";
import { LandingPage } from "./components/LandingPage";
import DocsPage from "./components/DocsPage";
import GuidesPage from "./components/GuidesPage";
import {
  DOC_SECTIONS,
  type DocSectionId,
  VALID_DOC_SECTIONS,
} from "./components/docsMeta";
import {
  getGuideBySlug,
  type GuideSlug,
  VALID_GUIDE_SLUGS,
} from "./components/guidesMeta";

const StudioApp = lazy(() => import("./App"));

type RouteState = {
  view: "landing" | "studio" | "docs" | "guides";
  phase?: StudioPhase;
  docSection?: DocSectionId;
  guideSlug?: GuideSlug;
};

const VALID_PHASES = new Set<StudioPhase>(["p1", "p2", "p3", "p4", "p5"]);

export function parseRoute(urlPath: string, search = ""): RouteState {
  const pathname = urlPath.replace(/\/+$/, "") || "/";
  if (pathname === "/studio" || pathname.startsWith("/studio/")) {
    const params = new URLSearchParams(search);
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
  if (pathname === "/guides" || pathname.startsWith("/guides/")) {
    const slug = pathname.slice("/guides".length).replace(/^\/+/, "") as GuideSlug;
    const guideSlug = slug && VALID_GUIDE_SLUGS.has(slug) ? slug : undefined;
    return { view: "guides", guideSlug };
  }
  return { view: "landing" };
}

function readRouteFromLocation(initialPath?: string): RouteState {
  if (initialPath !== undefined) {
    const [pathPart, searchPart = ""] = initialPath.split("?");
    return parseRoute(pathPart || "/", searchPart);
  }
  if (typeof window === "undefined") return { view: "landing" };
  return parseRoute(window.location.pathname, window.location.search);
}

export function Root({ initialPath }: { initialPath?: string }) {
  const [route, setRoute] = useState<RouteState>(() =>
    readRouteFromLocation(initialPath)
  );
  const [studioHydrated, setStudioHydrated] = useState(false);

  useEffect(() => {
    setStudioHydrated(true);
  }, []);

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

    if (route.view === "guides") {
      const activeGuide = route.guideSlug
        ? getGuideBySlug(route.guideSlug)
        : undefined;
      if (activeGuide) {
        document.title = `${activeGuide.title} · RailSpec Guide`;
        if (canonical) {
          canonical.href = `https://railspec.dev/guides/${activeGuide.slug}`;
        }
        if (description) {
          description.content = activeGuide.description;
        }
        return;
      }
      document.title = "Guides · RailSpec";
      if (canonical) canonical.href = "https://railspec.dev/guides";
      if (description) {
        description.content =
          "Practical engineering guides on stopping AI coding agents from changing tests, enforcing deterministic MCP guardrails, and catching spec-to-code drift in CI.";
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
  }, [route.view, route.docSection, route.guideSlug]);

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

  const openGuides = useCallback((slug?: GuideSlug) => {
    const nextUrl = slug ? `/guides/${slug}` : "/guides";
    window.history.pushState({}, "", nextUrl);
    setRoute({ view: "guides", guideSlug: slug });
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  const backToHome = useCallback(() => {
    window.history.pushState({}, "", "/");
    setRoute({ view: "landing" });
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  if (route.view === "studio") {
    const studioFallback = (
      <main className="min-h-screen bg-zinc-950 text-zinc-100 flex items-center justify-center px-6 py-16">
        <div className="max-w-xl text-center space-y-4">
          <p className="font-mono text-xs uppercase tracking-wider text-indigo-400">
            RailSpec Studio · Offline Demo Mode
          </p>
          <h1 className="text-3xl font-bold tracking-tight text-white">
            Interactive Executable Intent Workbench
          </h1>
          <p className="text-sm leading-relaxed text-zinc-400">
            Lint ambiguous natural language into typed schema bindings, probe
            edge-case counterexamples, simulate deterministic MCP guardrails,
            inspect the bidirectional spatial canvas, and verify contract drift
            in one intent.yaml — no API key required.
          </p>
          <p className="font-mono text-xs text-zinc-500">
            Loading RailSpec Studio...
          </p>
          <div className="pt-2 flex items-center justify-center gap-4 text-xs">
            <a href="/" className="text-indigo-400 hover:text-indigo-300">
              Back to Home
            </a>
            <a href="/docs" className="text-zinc-400 hover:text-zinc-200">
              Read Docs
            </a>
            <a href="/guides" className="text-zinc-400 hover:text-zinc-200">
              Engineering Guides
            </a>
          </div>
        </div>
      </main>
    );

    if (!studioHydrated) {
      return studioFallback;
    }

    return (
      <Suspense fallback={studioFallback}>
        <StudioApp onBackToHome={backToHome} initialPhase={route.phase} />
      </Suspense>
    );
  }

  if (route.view === "docs") {
    return (
      <DocsPage
        section={route.docSection ?? "overview"}
        onSelectSection={openDocs}
        onOpenGuides={openGuides}
        onBackToHome={backToHome}
        onOpenStudio={openStudio}
      />
    );
  }

  if (route.view === "guides") {
    return (
      <GuidesPage
        slug={route.guideSlug}
        onSelectGuide={openGuides}
        onOpenDocs={openDocs}
        onOpenStudio={openStudio}
        onBackToHome={backToHome}
      />
    );
  }

  return (
    <LandingPage
      onOpenStudio={openStudio}
      onOpenDocs={openDocs}
      onOpenGuides={openGuides}
    />
  );
}
