import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const DIST_DIR = path.resolve("dist");
const SITEMAP_PATH = path.resolve("public/sitemap.xml");
const PACKAGE_JSON = JSON.parse(readFileSync(path.resolve("package.json"), "utf8"));

function extractSitemapUrls(xml) {
  return Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g), (m) => m[1].trim());
}

function urlToDistFile(url) {
  const { pathname } = new URL(url);
  if (pathname === "/" || pathname === "") {
    return path.join(DIST_DIR, "index.html");
  }
  return path.join(DIST_DIR, `${pathname.replace(/^\/+/, "")}.html`);
}

function extractRootHtml(html) {
  const match = html.match(/<div id="root"(?:\s+data-ssr-path="[^"]*")?>/);
  assert.ok(match && match.index !== undefined, 'Missing <div id="root">');
  const contentStart = match.index + match[0].length;
  const bodyEndIdx = html.indexOf("</body>", contentStart);
  assert.notEqual(bodyEndIdx, -1, "Missing </body> after #root");
  const closeIdx = html.lastIndexOf("</div>", bodyEndIdx);
  assert.ok(closeIdx > contentStart, "Missing closing </div> for #root");
  return html.slice(contentStart, closeIdx);
}

function extractJsonLd(html) {
  const match = html.match(
    /<script type="application\/ld\+json">([\s\S]*?)<\/script>/
  );
  assert.ok(match, "Missing JSON-LD script block");
  return JSON.parse(match[1]);
}

test("sitemap.xml includes all core pages, docs sections, and flagship guide", () => {
  const xml = readFileSync(SITEMAP_PATH, "utf8");
  const urls = extractSitemapUrls(xml);

  assert.ok(urls.length >= 12, `Expected at least 12 URLs in sitemap, got ${urls.length}`);
  assert.ok(urls.includes("https://railspec.dev/"));
  assert.ok(urls.includes("https://railspec.dev/guides"));
  assert.ok(
    urls.includes(
      "https://railspec.dev/guides/stop-ai-coding-agents-from-changing-tests"
    )
  );
  assert.ok(urls.includes("https://railspec.dev/docs"));
  assert.ok(urls.includes("https://railspec.dev/docs/drift-and-diff-gate"));
  assert.ok(urls.includes("https://railspec.dev/studio"));
});

test("every sitemap URL is prerendered to static HTML with visible text, canonical, and valid JSON-LD", () => {
  const xml = readFileSync(SITEMAP_PATH, "utf8");
  const urls = extractSitemapUrls(xml);

  for (const url of urls) {
    const filePath = urlToDistFile(url);
    assert.ok(
      existsSync(filePath),
      `Missing prerendered HTML for ${url} at ${filePath}`
    );

    const { pathname } = new URL(url);
    if (pathname !== "/" && pathname !== "") {
      const folderIndex = path.join(DIST_DIR, pathname.replace(/^\/+/, ""), "index.html");
      assert.equal(
        existsSync(folderIndex),
        false,
        `Unexpected folder index.html at ${folderIndex} — flat .html files must be used so Cloudflare Pages serves no-slash URLs with 200`
      );
    }

    const html = readFileSync(filePath, "utf8");
    const rootHtml = extractRootHtml(html);

    assert.ok(
      rootHtml.length > 500,
      `Prerendered #root for ${url} is too short (${rootHtml.length} chars)`
    );
    assert.match(rootHtml, /<h1[\s>]/, `Prerendered ${url} should contain an <h1>`);
    assert.ok(
      html.includes(`<link rel="canonical" href="${url}" />`),
      `Canonical mismatch in ${filePath}: expected ${url}`
    );
    assert.ok(
      html.includes(`<meta property="og:url" content="${url}" />`),
      `og:url mismatch in ${filePath}: expected ${url}`
    );

    const jsonLd = extractJsonLd(html);
    assert.equal(jsonLd["@context"], "https://schema.org");
  }
});

test("homepage static HTML contains crawlable links and synced softwareVersion", () => {
  const html = readFileSync(path.join(DIST_DIR, "index.html"), "utf8");
  const rootHtml = extractRootHtml(html);

  assert.ok(rootHtml.includes('href="/guides"'), "Homepage missing /guides link");
  assert.ok(
    rootHtml.includes('href="/guides/stop-ai-coding-agents-from-changing-tests"'),
    "Homepage missing flagship guide link"
  );
  assert.ok(rootHtml.includes('href="/docs"'), "Homepage missing /docs link");
  assert.ok(rootHtml.includes('href="/studio"'), "Homepage missing /studio link");
  assert.ok(
    html.includes(`"softwareVersion": "${PACKAGE_JSON.version}"`),
    `Homepage JSON-LD softwareVersion should match package.json (${PACKAGE_JSON.version})`
  );
  assert.ok(
    rootHtml.includes(
      "How do I stop a coding agent from force pushing or running destructive git commands?"
    ),
    "Homepage missing force-push FAQ visible text"
  );
  assert.ok(
    rootHtml.includes('href="/docs/guardrails"'),
    "Homepage force-push FAQ missing /docs/guardrails link"
  );
  const jsonLd = extractJsonLd(html);
  const faqNode = (jsonLd["@graph"] ?? []).find((n) => n["@type"] === "FAQPage");
  assert.ok(faqNode, "Homepage missing FAQPage JSON-LD");
  assert.ok(
    faqNode.mainEntity.some(
      (q) =>
        q.name ===
        "How do I stop a coding agent from force pushing or running destructive git commands?"
    ),
    "Homepage FAQPage JSON-LD missing force-push FAQ"
  );
});

test("Cloudflare Pages _headers sets security headers for railspec.dev", () => {
  const headers = readFileSync(path.resolve("public/_headers"), "utf8");
  assert.match(headers, /Content-Security-Policy/);
  assert.match(headers, /X-Content-Type-Options:\s*nosniff/);
  assert.equal(existsSync(path.resolve("vercel.json")), false);
});

test("flagship guide static HTML has Article, HowTo, FAQPage, and RailSpec defense details", () => {
  const guideHtml = readFileSync(
    path.join(
      DIST_DIR,
      "guides/stop-ai-coding-agents-from-changing-tests.html"
    ),
    "utf8"
  );
  const rootHtml = extractRootHtml(guideHtml);
  const jsonLd = extractJsonLd(guideHtml);
  const types = (jsonLd["@graph"] ?? []).map((node) => node["@type"]);

  assert.ok(types.includes("Article"), "Guide missing Article JSON-LD");
  assert.ok(types.includes("HowTo"), "Guide missing HowTo JSON-LD");
  assert.ok(types.includes("FAQPage"), "Guide missing FAQPage JSON-LD");
  assert.ok(types.includes("BreadcrumbList"), "Guide missing BreadcrumbList JSON-LD");

  assert.ok(rootHtml.includes("How to Stop AI Coding Agents from Changing Your Tests"));
  assert.ok(rootHtml.includes("@railspec-generated"));
  assert.ok(rootHtml.includes("PreToolUse"));
  assert.ok(rootHtml.includes("railspec diff-gate"));
});
