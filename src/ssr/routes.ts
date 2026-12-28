import { version as PACKAGE_VERSION } from "../../package.json";
import { DOC_SECTIONS } from "../components/docsMeta";
import { GUIDES, type GuideMeta } from "../components/guidesMeta";

export const SITE_ORIGIN = "https://railspec.dev";

export interface PrerenderRoute {
  path: string;
  title: string;
  description: string;
  canonical: string;
  ogType: "website" | "article";
  /** Optional custom JSON-LD object; if omitted, index.html's default JSON-LD is preserved (with synced softwareVersion). */
  jsonLd?: Record<string, unknown>;
}

const PUBLISHER_ORG = {
  "@type": "Organization",
  name: "LoopGain Technologies Inc.",
  url: "https://github.com/loopgain-ai/railspec",
};

function buildGuideJsonLd(guide: GuideMeta, canonical: string): Record<string, unknown> {
  const graph: Record<string, unknown>[] = [
    {
      "@type": "Article",
      "@id": `${canonical}#article`,
      headline: guide.title,
      description: guide.description,
      url: canonical,
      datePublished: guide.publishedAt,
      dateModified: guide.updatedAt,
      author: PUBLISHER_ORG,
      publisher: PUBLISHER_ORG,
      image: `${SITE_ORIGIN}/og-image.png`,
      mainEntityOfPage: {
        "@type": "WebPage",
        "@id": canonical,
      },
    },
    {
      "@type": "BreadcrumbList",
      "@id": `${canonical}#breadcrumb`,
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: "Home",
          item: `${SITE_ORIGIN}/`,
        },
        {
          "@type": "ListItem",
          position: 2,
          name: "Guides",
          item: `${SITE_ORIGIN}/guides`,
        },
        {
          "@type": "ListItem",
          position: 3,
          name: guide.title,
          item: canonical,
        },
      ],
    },
  ];

  if (guide.slug === "stop-ai-coding-agents-from-changing-tests") {
    graph.push({
      "@type": "HowTo",
      "@id": `${canonical}#howto`,
      name: guide.title,
      description: guide.description,
      step: [
        {
          "@type": "HowToStep",
          position: 1,
          name: "Compile immutable assertion tests from intent.yaml",
          text: "Run npx railspec init and npx railspec compile --spec ./intent.yaml --format vitest (or pytest) to stamp generated test files with a @railspec-generated SHA-256 provenance header.",
        },
        {
          "@type": "HowToStep",
          position: 2,
          name: "Install PreToolUse guardrail hooks",
          text: "Run npx railspec setup claude --install ., npx railspec setup antigravity --install ~/.gemini/config/plugins/railspec, npx railspec setup codex --install ., or npx railspec setup cursor --install . to block direct edits to @railspec-generated test files before disk mutation. Codex CLI users then run /hooks once to trust the repo-local hook. Keep railspec diff-gate and railspec verify in CI as the merge gate.",
        },
        {
          "@type": "HowToStep",
          position: 3,
          name: "Enforce railspec diff-gate and drift in CI",
          text: "Run npx railspec validate --all, npx railspec drift --all --base origin/main --strict, and npx railspec diff-gate --base origin/main in CI to reject .skip(), @ts-ignore, entrypoint mocking, or weakened invariants.",
        },
      ],
    });
  }

  if (guide.faqs.length > 0) {
    graph.push({
      "@type": "FAQPage",
      "@id": `${canonical}#faq`,
      mainEntity: guide.faqs.map((faq) => ({
        "@type": "Question",
        name: faq.question,
        acceptedAnswer: {
          "@type": "Answer",
          text: faq.answer,
        },
      })),
    });
  }

  return {
    "@context": "https://schema.org",
    "@graph": graph,
  };
}

export function getPrerenderRoutes(): PrerenderRoute[] {
  const routes: PrerenderRoute[] = [
    {
      path: "/",
      title: "RailSpec · Executable Intent & Deterministic MCP Guardrails",
      description:
        "RailSpec — Executable Intent Studio & deterministic MCP guardrails. Turn AGENTS.md rules into contracts coding agents can't skip: tests, guardrails & CI drift.",
      canonical: `${SITE_ORIGIN}/`,
      ogType: "website",
    },
    {
      path: "/guides",
      title: "Guides · RailSpec",
      description:
        "Practical engineering guides on stopping AI coding agents from changing tests, enforcing deterministic MCP guardrails, and catching spec-to-code drift in CI.",
      canonical: `${SITE_ORIGIN}/guides`,
      ogType: "website",
      jsonLd: {
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "CollectionPage",
            "@id": `${SITE_ORIGIN}/guides#collection`,
            url: `${SITE_ORIGIN}/guides`,
            name: "RailSpec Engineering Guides",
            description:
              "Practical engineering guides on deterministic AI coding agent guardrails, immutable tests, and CI drift verification.",
            publisher: PUBLISHER_ORG,
          },
          {
            "@type": "BreadcrumbList",
            itemListElement: [
              {
                "@type": "ListItem",
                position: 1,
                name: "Home",
                item: `${SITE_ORIGIN}/`,
              },
              {
                "@type": "ListItem",
                position: 2,
                name: "Guides",
                item: `${SITE_ORIGIN}/guides`,
              },
            ],
          },
        ],
      },
    },
  ];

  for (const guide of GUIDES) {
    const path = `/guides/${guide.slug}`;
    const canonical = `${SITE_ORIGIN}${path}`;
    routes.push({
      path,
      title: `${guide.title} · RailSpec Guide`,
      description: guide.description,
      canonical,
      ogType: "article",
      jsonLd: buildGuideJsonLd(guide, canonical),
    });
  }

  for (const section of DOC_SECTIONS) {
    const path = section.id === "overview" ? "/docs" : `/docs/${section.id}`;
    const canonical = `${SITE_ORIGIN}${path}`;
    routes.push({
      path,
      title: `${section.title} · RailSpec Docs`,
      description: section.summary,
      canonical,
      ogType: "article",
      jsonLd: {
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "TechArticle",
            "@id": `${canonical}#article`,
            headline: section.title,
            description: section.summary,
            url: canonical,
            version: PACKAGE_VERSION,
            author: PUBLISHER_ORG,
            publisher: PUBLISHER_ORG,
          },
          {
            "@type": "BreadcrumbList",
            itemListElement: [
              {
                "@type": "ListItem",
                position: 1,
                name: "Home",
                item: `${SITE_ORIGIN}/`,
              },
              {
                "@type": "ListItem",
                position: 2,
                name: "Docs",
                item: `${SITE_ORIGIN}/docs`,
              },
              ...(section.id === "overview"
                ? []
                : [
                    {
                      "@type": "ListItem",
                      position: 3,
                      name: section.shortTitle,
                      item: canonical,
                    },
                  ]),
            ],
          },
        ],
      },
    });
  }

  routes.push({
    path: "/studio",
    title: "RailSpec Studio · Interactive Executable Intent Workbench",
    description:
      "Interactive RailSpec Studio — lint ambiguous natural language into typed bindings, probe edge cases, simulate deterministic MCP guardrails, and inspect the spatial canvas.",
    canonical: `${SITE_ORIGIN}/studio`,
    ogType: "website",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      name: "RailSpec Studio",
      url: `${SITE_ORIGIN}/studio`,
      applicationCategory: "DeveloperApplication",
      operatingSystem: "Web",
      softwareVersion: PACKAGE_VERSION,
      description:
        "Interactive browser workbench for authoring intent.yaml specs, probing edge cases, simulating deterministic MCP guardrails, and checking contract drift.",
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "USD",
      },
      publisher: PUBLISHER_ORG,
    },
  });

  return routes;
}
