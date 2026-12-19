import {
  buildConfirmationEmail,
  buildNewSubscriberNotificationEmail,
  buildNewTeamsLeadNotificationEmail,
  buildTeamsWaitlistConfirmationEmail,
  DEFAULT_FROM_EMAIL,
  type EmailContent,
} from "./subscribe-email";
import { buildUnsubscribeUrl } from "./unsubscribe";

export type SubscribeList = "updates" | "teams";

export const TEAM_SIZE_OPTIONS = ["2–5", "6–20", "21–50", "50+"] as const;
export type TeamSizeOption = (typeof TEAM_SIZE_OPTIONS)[number];

export interface SubscribeConfig {
  apiKey?: string;
  segmentId?: string;
  teamsSegmentId?: string;
  fromEmail?: string;
  notifyEmail?: string;
  unsubscribeSecret?: string;
  publicBaseUrl?: string;
}

export interface SubscribeResult {
  status: number;
  body: Record<string, unknown>;
}

const RESEND_API_BASE = "https://api.resend.com";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_EMAIL_LENGTH = 254;
const MAX_COMPANY_LENGTH = 120;
const MAX_ROLE_LENGTH = 100;
const EMAIL_PATTERN = /^[^\s@<>(),;:\\"[\]]+@[^\s@<>(),;:\\"[\]]+\.[^\s@<>(),;:\\"[\]]{2,}$/;

const SUCCESS_MESSAGE =
  "You're subscribed to RailSpec updates. Check your inbox for a confirmation email.";
const ALREADY_SUBSCRIBED_MESSAGE = "You're subscribed to RailSpec updates.";
const TEAMS_SUCCESS_MESSAGE =
  "You're on the RailSpec Teams Early Access list. Check your inbox for a confirmation email.";
const TEAMS_FALLBACK_MESSAGE =
  "You're on the RailSpec Teams Early Access list.";

const TEAM_SIZE_NORMALIZE_MAP: Record<string, TeamSizeOption> = {
  "2-5": "2–5",
  "2–5": "2–5",
  "6-20": "6–20",
  "6–20": "6–20",
  "21-50": "21–50",
  "21–50": "21–50",
  "50+": "50+",
};

export function normalizeOptionalText(
  raw: unknown,
  maxLength: number
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, maxLength);
}

export function normalizeTeamSize(raw: unknown): TeamSizeOption | undefined {
  if (typeof raw !== "string") return undefined;
  const key = raw.trim().replace(/\s+/g, "");
  return TEAM_SIZE_NORMALIZE_MAP[key];
}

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
  const list: SubscribeList = payload.list === "teams" ? "teams" : "updates";
  const isTeams = list === "teams";

  // Honeypot check: silently succeed without calling Resend when filled by bots.
  const honeypot =
    typeof payload.website === "string" ? payload.website.trim() : "";
  if (honeypot.length > 0) {
    return {
      status: 200,
      body: {
        ok: true,
        message: isTeams ? TEAMS_SUCCESS_MESSAGE : SUCCESS_MESSAGE,
      },
    };
  }

  const email = normalizeAndValidateEmail(payload.email);
  if (!email) {
    return { status: 400, body: { error: "Please enter a valid email address." } };
  }

  const company = isTeams
    ? normalizeOptionalText(payload.company, MAX_COMPANY_LENGTH)
    : undefined;
  const role = isTeams
    ? normalizeOptionalText(payload.role, MAX_ROLE_LENGTH)
    : undefined;
  const teamSize = isTeams ? normalizeTeamSize(payload.teamSize) : undefined;
  const includeUpdates = isTeams && payload.includeUpdates === true;

  const apiKey = config.apiKey?.trim();
  const updatesSegmentId = config.segmentId?.trim();
  const teamsSegmentId = config.teamsSegmentId?.trim();

  const targetSegmentIds: string[] = [];
  if (isTeams) {
    if (!apiKey || !teamsSegmentId) {
      return {
        status: 503,
        body: {
          error:
            "Teams early access signup is temporarily unavailable. Please try again later.",
        },
      };
    }
    targetSegmentIds.push(teamsSegmentId);
    if (includeUpdates && updatesSegmentId && updatesSegmentId !== teamsSegmentId) {
      targetSegmentIds.push(updatesSegmentId);
    }
  } else {
    if (!apiKey || !updatesSegmentId) {
      return {
        status: 503,
        body: {
          error: "Email signup is temporarily unavailable. Please try again later.",
        },
      };
    }
    targetSegmentIds.push(updatesSegmentId);
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };

  const fromEmail = config.fromEmail?.trim() || DEFAULT_FROM_EMAIL;
  const notifyEmail = normalizeAndValidateEmail(config.notifyEmail);

  const sendEmail = async (
    to: string,
    content: EmailContent,
    extraHeaders?: Record<string, string>
  ): Promise<boolean> => {
    try {
      const payloadBody: Record<string, unknown> = {
        from: fromEmail,
        to: [to],
        subject: content.subject,
        html: content.html,
        text: content.text,
      };
      if (extraHeaders && Object.keys(extraHeaders).length > 0) {
        payloadBody.headers = extraHeaders;
      }
      const sendRes = await fetchWithTimeout(
        fetchImpl,
        `${RESEND_API_BASE}/emails`,
        {
          method: "POST",
          headers,
          body: JSON.stringify(payloadBody),
        }
      );
      return sendRes.ok;
    } catch {
      return false;
    }
  };

  const sendConfirmationAndNotification = async (): Promise<boolean> => {
    const signingSecret = config.unsubscribeSecret?.trim() || apiKey;
    const unsubscribeUrl = await buildUnsubscribeUrl({
      email,
      list,
      secret: signingSecret,
      publicBaseUrl: config.publicBaseUrl,
    });

    const confirmationContent = isTeams
      ? buildTeamsWaitlistConfirmationEmail({ includeUpdates, unsubscribeUrl })
      : buildConfirmationEmail({ unsubscribeUrl });

    const listUnsubscribeHeaders: Record<string, string> = {
      "List-Unsubscribe": `<${unsubscribeUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    };

    const ownerNotification = notifyEmail
      ? isTeams
        ? buildNewTeamsLeadNotificationEmail({
            email,
            company,
            role,
            teamSize,
            includeUpdates,
          })
        : buildNewSubscriberNotificationEmail(email)
      : null;

    const [confirmationSent] = await Promise.all([
      sendEmail(email, confirmationContent, listUnsubscribeHeaders),
      ownerNotification
        ? sendEmail(notifyEmail!, ownerNotification)
        : Promise.resolve(false),
    ]);

    return confirmationSent;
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
          segments: targetSegmentIds.map((id) => ({ id })),
        }),
      }
    );

    if (createRes.ok) {
      const confirmationSent = await sendConfirmationAndNotification();
      return {
        status: 200,
        body: {
          ok: true,
          message: isTeams
            ? confirmationSent
              ? TEAMS_SUCCESS_MESSAGE
              : TEAMS_FALLBACK_MESSAGE
            : confirmationSent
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

    // If the contact already exists globally in Resend, ensure they are in each target segment.
    if (isAlreadyExistsError(createRes.status, createErrText)) {
      let allSegmentsOk = true;
      for (const segId of targetSegmentIds) {
        const addSegmentRes = await fetchWithTimeout(
          fetchImpl,
          `${RESEND_API_BASE}/contacts/${encodeURIComponent(email)}/segments/${encodeURIComponent(segId)}`,
          {
            method: "POST",
            headers,
          }
        );

        if (!addSegmentRes.ok) {
          const addErrText = await addSegmentRes.text().catch(() => "");
          if (!isAlreadyExistsError(addSegmentRes.status, addErrText)) {
            allSegmentsOk = false;
            break;
          }
        }
      }

      if (allSegmentsOk) {
        if (isTeams) {
          // Existing contacts (e.g. already subscribed to general updates) joining
          // Teams still get a Teams confirmation and trigger the owner lead alert.
          const confirmationSent = await sendConfirmationAndNotification();
          return {
            status: 200,
            body: {
              ok: true,
              message: confirmationSent
                ? TEAMS_SUCCESS_MESSAGE
                : TEAMS_FALLBACK_MESSAGE,
            },
          };
        }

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
