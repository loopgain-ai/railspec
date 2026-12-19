import {
  escapeHtml,
  SENDER_CONTACT_EMAIL,
  SENDER_MAILING_ADDRESS,
  SENDER_NAME,
} from "./subscribe-email";
import { normalizeAndValidateEmail, type SubscribeList } from "./subscribe";

export interface UnsubscribeConfig {
  apiKey?: string;
  segmentId?: string;
  teamsSegmentId?: string;
  unsubscribeSecret?: string;
  publicBaseUrl?: string;
}

export interface UnsubscribeResult {
  status: number;
  html: string;
  contentType?: string;
}

const RESEND_API_BASE = "https://api.resend.com";
const REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_PUBLIC_BASE_URL = "https://railspec.dev";
const TOKEN_DOMAIN = "railspec:unsubscribe:v1";

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function computeHmacSha256(
  message: string,
  secret: string
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return toBase64Url(new Uint8Array(sig));
}

export async function signUnsubscribeToken(
  email: string,
  list: SubscribeList,
  secret: string
): Promise<string> {
  const normalized = normalizeAndValidateEmail(email) ?? email.trim().toLowerCase();
  return computeHmacSha256(`${TOKEN_DOMAIN}:${normalized}:${list}`, secret);
}

export async function verifyUnsubscribeToken(
  email: string,
  list: SubscribeList,
  token: string,
  secret: string
): Promise<boolean> {
  if (!token || !secret) return false;
  const expected = await signUnsubscribeToken(email, list, secret);
  return constantTimeEqual(expected, token.trim());
}

export async function buildUnsubscribeUrl(options: {
  email: string;
  list: SubscribeList;
  secret: string;
  publicBaseUrl?: string;
}): Promise<string> {
  const base = (options.publicBaseUrl?.trim() || DEFAULT_PUBLIC_BASE_URL).replace(
    /\/+$/,
    ""
  );
  const token = await signUnsubscribeToken(
    options.email,
    options.list,
    options.secret
  );
  const params = new URLSearchParams({
    email: options.email,
    list: options.list,
    token,
  });
  return `${base}/api/unsubscribe?${params.toString()}`;
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function renderUnsubscribePage(options: {
  title: string;
  badge: string;
  heading: string;
  bodyHtml: string;
  actionHtml?: string;
}): string {
  const senderLine = `${escapeHtml(SENDER_NAME)}, ${escapeHtml(SENDER_MAILING_ADDRESS)} · <a href="mailto:${SENDER_CONTACT_EMAIL}" style="color:#a1a1aa;text-decoration:underline;">${SENDER_CONTACT_EMAIL}</a>`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <meta name="robots" content="noindex,nofollow" />
    <title>${escapeHtml(options.title)}</title>
  </head>
  <body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background-color:#09090b;color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
    <main style="width:100%;max-width:460px;background-color:#111116;border:1px solid #27272a;border-radius:16px;overflow:hidden;box-shadow:0 24px 64px rgba(0,0,0,0.55);">
      <div style="height:3px;background:linear-gradient(90deg,#6366f1 0%,#a78bfa 50%,#34d399 100%);"></div>
      <div style="padding:28px 28px 24px 28px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <a href="https://railspec.dev" style="display:inline-flex;align-items:center;gap:10px;text-decoration:none;color:#ffffff;font-weight:700;font-size:15px;letter-spacing:-0.02em;">
            <img src="https://railspec.dev/logo-email.png" width="28" height="28" alt="RailSpec" style="display:block;border-radius:7px;" />
            <span>RailSpec</span>
          </a>
          <span style="display:inline-block;padding:3px 10px;border-radius:999px;background-color:#18181b;border:1px solid #27272a;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:11px;font-weight:600;color:#a1a1aa;letter-spacing:0.04em;">
            ${escapeHtml(options.badge)}
          </span>
        </div>

        <h1 style="margin:22px 0 0 0;font-size:21px;line-height:1.3;font-weight:700;letter-spacing:-0.02em;color:#ffffff;">
          ${escapeHtml(options.heading)}
        </h1>

        <div style="margin:12px 0 0 0;font-size:14px;line-height:1.6;color:#a1a1aa;">
          ${options.bodyHtml}
        </div>

        ${options.actionHtml ? `<div style="margin-top:22px;">${options.actionHtml}</div>` : ""}
      </div>
      <footer style="padding:16px 28px;background-color:#0c0c10;border-top:1px solid #1f1f24;font-size:12px;line-height:1.5;color:#71717a;">
        ${senderLine}
      </footer>
    </main>
  </body>
</html>`;
}

function parseListParam(raw: string | null | undefined): SubscribeList {
  return raw === "teams" ? "teams" : "updates";
}

export async function handleUnsubscribeRequest(
  params: {
    method: string;
    email?: string | null;
    list?: string | null;
    token?: string | null;
  },
  config: UnsubscribeConfig,
  fetchImpl: typeof fetch = fetch
): Promise<UnsubscribeResult> {
  const method = params.method.toUpperCase();
  if (method !== "GET" && method !== "POST") {
    return {
      status: 405,
      html: renderUnsubscribePage({
        title: "Method Not Allowed · RailSpec",
        badge: "ERROR",
        heading: "Method not allowed",
        bodyHtml: "<p style=\"margin:0;\">Please use the unsubscribe link from your email.</p>",
      }),
    };
  }

  const email = normalizeAndValidateEmail(params.email);
  const list = parseListParam(params.list);
  const token = typeof params.token === "string" ? params.token.trim() : "";
  const apiKey = config.apiKey?.trim();
  const signingSecret = config.unsubscribeSecret?.trim() || apiKey;

  if (!apiKey || !signingSecret) {
    return {
      status: 503,
      html: renderUnsubscribePage({
        title: "Unsubscribe Unavailable · RailSpec",
        badge: "UNAVAILABLE",
        heading: "Unsubscribe is temporarily unavailable",
        bodyHtml: `<p style="margin:0;">Please email <a href="mailto:${SENDER_CONTACT_EMAIL}?subject=Unsubscribe" style="color:#a5b4fc;text-decoration:underline;">${SENDER_CONTACT_EMAIL}</a> and we'll remove you immediately.</p>`,
      }),
    };
  }

  if (!email || !token || !(await verifyUnsubscribeToken(email, list, token, signingSecret))) {
    return {
      status: 400,
      html: renderUnsubscribePage({
        title: "Invalid Unsubscribe Link · RailSpec",
        badge: "INVALID LINK",
        heading: "This unsubscribe link is invalid",
        bodyHtml: `<p style="margin:0;">The link may have been truncated or modified. You can email <a href="mailto:${SENDER_CONTACT_EMAIL}?subject=Unsubscribe" style="color:#a5b4fc;text-decoration:underline;">${SENDER_CONTACT_EMAIL}</a> anytime to unsubscribe.</p>`,
      }),
    };
  }

  const listLabel =
    list === "teams" ? "RailSpec Teams Early Access" : "RailSpec updates";

  // GET renders a confirmation button so email security scanners prefetching links
  // never accidentally unsubscribe a recipient.
  if (method === "GET") {
    const actionUrl = `/api/unsubscribe?${new URLSearchParams({
      email,
      list,
      token,
    }).toString()}`;

    return {
      status: 200,
      html: renderUnsubscribePage({
        title: "Confirm Unsubscribe · RailSpec",
        badge: "UNSUBSCRIBE",
        heading: `Unsubscribe from ${listLabel}?`,
        bodyHtml: `<p style="margin:0;">Click below to unsubscribe <strong style="color:#ffffff;">${escapeHtml(email)}</strong> from RailSpec emails.</p>`,
        actionHtml: `<form method="POST" action="${escapeHtml(actionUrl)}" style="margin:0;">
          <button type="submit" style="width:100%;padding:11px 18px;border:0;border-radius:10px;background-color:#4f46e5;color:#ffffff;font-size:14px;font-weight:600;cursor:pointer;">
            Confirm unsubscribe
          </button>
        </form>`,
      }),
    };
  }

  // POST executes the unsubscribe (both RFC 8058 one-click and the confirmation button).
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };

  try {
    const patchRes = await fetchWithTimeout(
      fetchImpl,
      `${RESEND_API_BASE}/contacts/${encodeURIComponent(email)}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ unsubscribed: true }),
      }
    );

    // 404 means the contact doesn't exist in Resend (already deleted/unsubscribed).
    if (!patchRes.ok && patchRes.status !== 404) {
      return {
        status: 502,
        html: renderUnsubscribePage({
          title: "Unsubscribe Failed · RailSpec",
          badge: "ERROR",
          heading: "Could not process your unsubscribe right now",
          bodyHtml: `<p style="margin:0;">Please try again in a moment, or email <a href="mailto:${SENDER_CONTACT_EMAIL}?subject=Unsubscribe" style="color:#a5b4fc;text-decoration:underline;">${SENDER_CONTACT_EMAIL}</a>.</p>`,
        }),
      };
    }

    const segmentId =
      list === "teams"
        ? config.teamsSegmentId?.trim()
        : config.segmentId?.trim();
    if (segmentId) {
      try {
        await fetchWithTimeout(
          fetchImpl,
          `${RESEND_API_BASE}/contacts/${encodeURIComponent(email)}/segments/${encodeURIComponent(segmentId)}`,
          {
            method: "DELETE",
            headers,
          }
        );
      } catch {
        // Best-effort segment cleanup; contact is already marked unsubscribed globally.
      }
    }

    return {
      status: 200,
      html: renderUnsubscribePage({
        title: "Unsubscribed · RailSpec",
        badge: "UNSUBSCRIBED",
        heading: "You've been unsubscribed",
        bodyHtml: `<p style="margin:0;"><strong style="color:#ffffff;">${escapeHtml(email)}</strong> has been unsubscribed from RailSpec emails. You won't hear from us again unless you sign up again on railspec.dev.</p>`,
        actionHtml: `<a href="https://railspec.dev" style="display:inline-block;padding:10px 16px;border-radius:10px;border:1px solid #27272a;background-color:#18181b;color:#e4e4e7;font-size:13px;font-weight:500;text-decoration:none;">Back to railspec.dev</a>`,
      }),
    };
  } catch {
    return {
      status: 502,
      html: renderUnsubscribePage({
        title: "Unsubscribe Failed · RailSpec",
        badge: "ERROR",
        heading: "Could not process your unsubscribe right now",
        bodyHtml: `<p style="margin:0;">Please try again in a moment, or email <a href="mailto:${SENDER_CONTACT_EMAIL}?subject=Unsubscribe" style="color:#a5b4fc;text-decoration:underline;">${SENDER_CONTACT_EMAIL}</a>.</p>`,
      }),
    };
  }
}
