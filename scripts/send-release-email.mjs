#!/usr/bin/env node
/**
 * Draft, test-preview, or send a RailSpec-styled release update email via Resend.
 *
 * Uses the shared layout in `server/subscribe-email.ts` so release updates match
 * the signup confirmation email 1:1. Defaults to `--preview` (dry run) and NEVER
 * sends a broadcast unless `--send` is explicitly passed.
 *
 * Examples:
 *   node scripts/send-release-email.mjs \
 *     --version v0.1.2 \
 *     --summary "Faster drift checks and new Cursor guardrail presets." \
 *     --highlight "Faster drift checks::Tier 1 structural checks now run 2x faster." \
 *     --highlight "Cursor presets::One-command setup for Cursor rules and MCP." \
 *     --preview
 *
 *   # Send a preview to your own inbox first:
 *   RESEND_API_KEY=re_... node scripts/send-release-email.mjs ... --test you@example.com
 *
 *   # Create a draft Broadcast in Resend (does not send):
 *   RESEND_API_KEY=re_... RESEND_SEGMENT_ID=... node scripts/send-release-email.mjs ... --draft
 *
 *   # Send Broadcast to the RailSpec segment (requires explicit --send):
 *   RESEND_API_KEY=re_... RESEND_SEGMENT_ID=... node scripts/send-release-email.mjs ... --send
 */

import { build } from "esbuild";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const RESEND_API_BASE = "https://api.resend.com";

async function loadEmailTemplates() {
  const entryPoint = resolve(__dirname, "../server/subscribe-email.ts");
  const res = await build({
    entryPoints: [entryPoint],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
  });
  const code = res.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
  return import(dataUrl);
}

function parseArgs(argv) {
  const args = {
    version: "",
    headline: "",
    summary: "",
    releaseUrl: "",
    ctaLabel: "",
    highlights: [],
    mode: "preview",
    testEmail: "",
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--version") args.version = argv[++i] ?? "";
    else if (token === "--headline") args.headline = argv[++i] ?? "";
    else if (token === "--summary") args.summary = argv[++i] ?? "";
    else if (token === "--url") args.releaseUrl = argv[++i] ?? "";
    else if (token === "--cta") args.ctaLabel = argv[++i] ?? "";
    else if (token === "--highlight") {
      const raw = argv[++i] ?? "";
      const [title, ...rest] = raw.split("::");
      args.highlights.push({
        title: title.trim(),
        detail: rest.join("::").trim(),
      });
    } else if (token === "--preview") {
      args.mode = "preview";
    } else if (token === "--draft") {
      args.mode = "draft";
    } else if (token === "--send") {
      args.mode = "send";
    } else if (token === "--test") {
      args.mode = "test";
      args.testEmail = argv[++i] ?? "";
    } else if (token === "--help" || token === "-h") {
      printUsage();
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${token}`);
      printUsage();
      process.exit(1);
    }
  }

  return args;
}

function printUsage() {
  console.log(`Usage:
  node scripts/send-release-email.mjs \\
    --version <vX.Y.Z> \\
    --summary "<short summary>" \\
    --highlight "<Title>::<Detail>" [--highlight ...] \\
    [--headline "<custom headline>"] \\
    [--url "<release url>"] \\
    [--cta "<button label>"] \\
    [--preview | --test <email> | --draft | --send]`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.version || !args.summary || args.highlights.length === 0) {
    console.error(
      "Error: --version, --summary, and at least one --highlight are required."
    );
    printUsage();
    process.exit(1);
  }

  const { buildReleaseUpdateEmail, DEFAULT_FROM_EMAIL } =
    await loadEmailTemplates();

  const isBroadcast = args.mode === "draft" || args.mode === "send";
  const email = buildReleaseUpdateEmail({
    version: args.version,
    headline: args.headline || undefined,
    summary: args.summary,
    highlights: args.highlights,
    releaseUrl: args.releaseUrl || undefined,
    ctaLabel: args.ctaLabel || undefined,
    isBroadcast,
  });

  const fromEmail = process.env.RESEND_FROM_EMAIL?.trim() || DEFAULT_FROM_EMAIL;

  if (args.mode === "preview") {
    console.log(`Mode:    preview (no email sent)`);
    console.log(`From:    ${fromEmail}`);
    console.log(`Subject: ${email.subject}`);
    console.log(`HTML:    ${email.html.length} chars`);
    console.log("\n--- Plain-text preview ---\n");
    console.log(email.text);
    return;
  }

  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    console.error("Error: RESEND_API_KEY environment variable is required.");
    process.exit(1);
  }

  const headers = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };

  if (args.mode === "test") {
    if (!args.testEmail) {
      console.error("Error: --test requires a recipient email address.");
      process.exit(1);
    }
    const res = await fetch(`${RESEND_API_BASE}/emails`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        from: fromEmail,
        to: [args.testEmail],
        subject: `[Preview] ${email.subject}`,
        html: email.html,
        text: email.text,
      }),
    });
    const body = await res.text();
    if (!res.ok) {
      console.error(`Resend error (${res.status}): ${body}`);
      process.exit(1);
    }
    console.log(`Sent test preview to ${args.testEmail}: ${body}`);
    return;
  }

  const segmentId = (
    process.env.RESEND_SEGMENT_ID ?? process.env.RESEND_AUDIENCE_ID
  )?.trim();
  if (!segmentId) {
    console.error(
      "Error: RESEND_SEGMENT_ID environment variable is required for --draft or --send."
    );
    process.exit(1);
  }

  const normalizedVersion = args.version.startsWith("v")
    ? args.version
    : `v${args.version}`;

  const res = await fetch(`${RESEND_API_BASE}/broadcasts`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: `RailSpec ${normalizedVersion} Release Update`,
      segment_id: segmentId,
      from: fromEmail,
      subject: email.subject,
      html: email.html,
      text: email.text,
      send: args.mode === "send",
    }),
  });
  const body = await res.text();
  if (!res.ok) {
    console.error(`Resend error (${res.status}): ${body}`);
    process.exit(1);
  }
  console.log(
    args.mode === "send"
      ? `Broadcast sent to segment ${segmentId}: ${body}`
      : `Draft broadcast created in Resend for segment ${segmentId}: ${body}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
