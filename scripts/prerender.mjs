import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DIST_DIR = path.resolve("dist");
const DIST_SSR_DIR = path.resolve("dist-ssr");
const SITEMAP_PATH = path.resolve("public/sitemap.xml");
const PACKAGE_JSON_PATH = path.resolve("package.json");

function escapeHtmlAttr(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtmlText(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function replaceMetaByName(html, name, content) {
  const escaped = escapeHtmlAttr(content);
  const re = new RegExp(
    `(<meta\\s+name="${name}"\\s+content=")[^"]*("\\s*/>)`,
    "s"
  );
  if (!re.test(html)) {
    throw new Error(`Could not find <meta name="${name}"> in dist/index.html`);
  }
  return html.replace(re, `$1${escaped}$2`);
}

function replaceMetaByProperty(html, property, content) {
  const escaped = escapeHtmlAttr(content);
  const re = new RegExp(
    `(<meta\\s+property="${property}"\\s+content=")[^"]*("\\s*/>)`,
    "s"
  );
  if (!re.test(html)) {
    throw new Error(
      `Could not find <meta property="${property}"> in dist/index.html`
    );
  }
  return html.replace(re, `$1${escaped}$2`);
}

function buildRouteHtml(template, appHtml, route, packageVersion) {
  let html = template;

  if (!html.includes('<div id="root"></div>')) {
    throw new Error('Could not find <div id="root"></div> in dist/index.html');
  }
  html = html.replace(
    '<div id="root"></div>',
    () =>
      `<div id="root" data-ssr-path="${escapeHtmlAttr(route.path)}">${appHtml}</div>`
  );

  html = html.replace(
    /<title>[\s\S]*?<\/title>/,
    () => `<title>${escapeHtmlText(route.title)}</title>`
  );
  html = html.replace(
    /(<link\s+rel="canonical"\s+href=")[^"]*("\s*\/>)/,
    `$1${escapeHtmlAttr(route.canonical)}$2`
  );

  html = replaceMetaByName(html, "description", route.description);
  html = replaceMetaByProperty(html, "og:url", route.canonical);
  html = replaceMetaByProperty(html, "og:title", route.title);
  html = replaceMetaByProperty(html, "og:description", route.description);
  html = replaceMetaByProperty(html, "og:type", route.ogType);
  html = replaceMetaByName(html, "twitter:title", route.title);
  html = replaceMetaByName(html, "twitter:description", route.description);

  if (route.jsonLd) {
    const serialized = JSON.stringify(route.jsonLd, null, 2).replace(
      /<\/script/gi,
      "<\\/script"
    );
    html = html.replace(
      /<script type="application\/ld\+json">[\s\S]*?<\/script>/,
      () => `<script type="application/ld+json">\n${serialized}\n    </script>`
    );
  } else {
    // Keep homepage's rich WebSite + SoftwareApplication + FAQPage JSON-LD,
    // and ensure softwareVersion matches package.json.
    html = html.replace(
      /"softwareVersion":\s*"[^"]*"/,
      `"softwareVersion": "${packageVersion}"`
    );
  }

  return html;
}

async function main() {
  const pkg = JSON.parse(readFileSync(PACKAGE_JSON_PATH, "utf8"));
  const templatePath = path.join(DIST_DIR, "index.html");
  const template = readFileSync(templatePath, "utf8");

  const entryUrl = pathToFileURL(path.join(DIST_SSR_DIR, "entry-server.js")).href;
  const { renderRoute, getPrerenderRoutes } = await import(entryUrl);
  const routes = getPrerenderRoutes();

  const sitemapXml = readFileSync(SITEMAP_PATH, "utf8");
  const missingFromSitemap = [];

  for (const route of routes) {
    const appHtml = renderRoute(route.path);
    if (!appHtml || appHtml.trim().length < 100) {
      throw new Error(
        `SSR output for route "${route.path}" was unexpectedly empty`
      );
    }

    const finalHtml = buildRouteHtml(template, appHtml, route, pkg.version);
    const outPath =
      route.path === "/"
        ? templatePath
        : path.join(DIST_DIR, route.path.replace(/^\/+/, ""), "index.html");

    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, finalHtml, "utf8");

    if (!sitemapXml.includes(`<loc>${route.canonical}</loc>`)) {
      missingFromSitemap.push(route.canonical);
    }
  }

  if (missingFromSitemap.length > 0) {
    throw new Error(
      `public/sitemap.xml is missing prerendered routes:\n  - ${missingFromSitemap.join("\n  - ")}`
    );
  }

  rmSync(DIST_SSR_DIR, { recursive: true, force: true });
  console.log(
    `Prerendered ${routes.length} routes to dist/ and verified public/sitemap.xml`
  );
}

main().catch((err) => {
  console.error("[prerender] Failed:", err);
  process.exit(1);
});
