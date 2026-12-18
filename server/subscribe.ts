import {
  buildConfirmationEmail,
  buildNewSubscriberNotificationEmail,
  DEFAULT_FROM_EMAIL,
} from "./subscribe-email";

export interface SubscribeConfig {
  apiKey?: string;
  segmentId?: string;
  fromEmail?: string;
  notifyEmail?: string;
}

export interface SubscribeResult {
  status: number;
  body: Record<string, unknown>;
}

const RESEND_API_BASE = "https://api.resend.com";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_EMAIL_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@<>(),;:\\"[\]]+@[^\s@<>(),;:\\"[\]]+\.[^\s@<>(),;:\\"[\]]{2,}$/;

const SUCCESS_MESSAGE =
  "You're subscribed to RailSpec updates. Check your inbox for a confirmation email.";
const ALREADY_SUBSCRIBED_MESSAGE = "You're subscribed to RailSpec updates.";

export function normalizeAndValidateEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (!email || email.length > MAX_EMAIL_LENGTH) return null;
  if (!EMAIL_PATTERN.test(email)) return null;
  const [local, domain] = email.split("@");
  if (!local || !domain || local.length > 64) return null;
  if (domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) {
    return null;
  }
  return email;
}

function isAlreadyExistsError(status: number, bodyText: string): boolean {
  if (status === 409) return true;
  if (status === 422 || status === 400) {
    return /already\s+exists|duplicate/i.test(bodyText);
  }
  return false;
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

export async function handleSubscribeRequest(
  body: unknown,
  config: SubscribeConfig,
  fetchImpl: typeof fetch = fetch
): Promise<SubscribeResult> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { status: 400, body: { error: "Invalid request payload." } };
  }

  const payload = body as Record<string, unknown>;

  // Honeypot check: silently succeed without calling Resend when filled by bots.
  const honeypot =
    typeof payload.website === "string"
      ? payload.website.trim()
      : typeof payload.company === "string"
        ? payload.company.trim()
        : "";
  if (honeypot.length > 0) {
    return { status: 200, body: { ok: true, message: SUCCESS_MESSAGE } };
  }

  const email = normalizeAndValidateEmail(payload.email);
  if (!email) {
    return { status: 400, body: { error: "Please enter a valid email address." } };
  }

  const apiKey = config.apiKey?.trim();
  const segmentId = config.segmentId?.trim();
  if (!apiKey || !segmentId) {
    return {
      status: 503,
      body: {
        error: "Email signup is temporarily unavailable. Please try again later.",
      },
    };
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };

  try {
    const createRes = await fetchWithTimeout(
      fetchImpl,
      `${RESEND_API_BASE}/contacts`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          email,
          unsubscribed: false,
          segments: [{ id: segmentId }],
        }),
      }
    );

    if (createRes.ok) {
      const fromEmail = config.fromEmail?.trim() || DEFAULT_FROM_EMAIL;
      const emailContent = buildConfirmationEmail();
      const notifyEmail = normalizeAndValidateEmail(config.notifyEmail);

      const sendConfirmation = async (): Promise<boolean> => {
        try {
          const sendRes = await fetchWithTimeout(
            fetchImpl,
            `${RESEND_API_BASE}/emails`,
            {
              method: "POST",
              headers,
              body: JSON.stringify({
                from: fromEmail,
                to: [email],
                subject: emailContent.subject,
                html: emailContent.html,
                text: emailContent.text,
              }),
            }
          );
          return sendRes.ok;
        } catch {
          return false;
        }
      };

      const sendOwnerNotification = async (): Promise<void> => {
        if (!notifyEmail) return;
        const notification = buildNewSubscriberNotificationEmail(email);
        try {
          await fetchWithTimeout(fetchImpl, `${RESEND_API_BASE}/emails`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              from: fromEmail,
              to: [notifyEmail],
              subject: notification.subject,
              html: notification.html,
              text: notification.text,
            }),
          });
        } catch {
          // Best-effort owner notification; never fail the user's signup.
        }
      };

      const [confirmationSent] = await Promise.all([
        sendConfirmation(),
        sendOwnerNotification(),
      ]);

      return {
        status: 200,
        body: {
          ok: true,
          message: confirmationSent
            ? SUCCESS_MESSAGE
            : ALREADY_SUBSCRIBED_MESSAGE,
        },
      };
    }

    if (createRes.status === 429) {
      return {
        status: 429,
        body: { error: "Too many signup attempts. Please try again in a minute." },
      };
    }

    const createErrText = await createRes.text().catch(() => "");

    // If the contact already exists globally in Resend, ensure they are in this segment.
    if (isAlreadyExistsError(createRes.status, createErrText)) {
      const addSegmentRes = await fetchWithTimeout(
        fetchImpl,
        `${RESEND_API_BASE}/contacts/${encodeURIComponent(email)}/segments/${encodeURIComponent(segmentId)}`,
        {
          method: "POST",
          headers,
        }
      );

      if (addSegmentRes.ok) {
        return {
          status: 200,
          body: { ok: true, message: ALREADY_SUBSCRIBED_MESSAGE },
        };
      }

      const addErrText = await addSegmentRes.text().catch(() => "");
      if (isAlreadyExistsError(addSegmentRes.status, addErrText)) {
        return {
          status: 200,
          body: { ok: true, message: ALREADY_SUBSCRIBED_MESSAGE },
        };
      }
    }

    return {
      status: 502,
      body: {
        error: "Could not complete signup right now. Please try again later.",
      },
    };
  } catch {
    return {
      status: 502,
      body: {
        error: "Could not complete signup right now. Please try again later.",
      },
    };
  }
}
