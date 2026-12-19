export const DEFAULT_FROM_EMAIL = "RailSpec <updates@railspec.dev>";

// CASL: every commercial email must name the sender, a mailing address and a
// way to reach them. Keep the address working for at least 60 days after each send.
export const SENDER_NAME = "LoopGain Technologies Inc.";
export const SENDER_MAILING_ADDRESS =
  "551 Lakeshore Rd E, Suite 285, Mississauga, ON L5G 0A8, Canada";
export const SENDER_CONTACT_EMAIL = "hello@railspec.dev";
const SENDER_LINE = `${SENDER_NAME}, ${SENDER_MAILING_ADDRESS} · ${SENDER_CONTACT_EMAIL}`;

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

export type ConfirmationEmailContent = EmailContent;

export interface EmailHighlight {
  title: string;
  detail: string;
}

export interface RailSpecEmailLayoutOptions {
  subject: string;
  badgeText: string;
  heading: string;
  introText: string;
  introHtml?: string;
  sectionLabel: string;
  highlights: EmailHighlight[];
  ctaLabel: string;
  ctaUrl: string;
  includeBroadcastUnsubscribe?: boolean;
  unsubscribeUrl?: string;
  footerReason?: string;
}

export interface ReleaseUpdateEmailInput {
  version: string;
  headline?: string;
  summary: string;
  highlights: EmailHighlight[];
  releaseUrl?: string;
  ctaLabel?: string;
  isBroadcast?: boolean;
}

export interface TeamsLeadEmailInput {
  email: string;
  company?: string;
  role?: string;
  teamSize?: string;
  includeUpdates?: boolean;
}

const BULLET_COLORS = ["#38bdf8", "#a78bfa", "#34d399"] as const;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeHref(url: string): string {
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return escapeHtml(trimmed);
  }
  return "https://railspec.dev";
}

export function buildRailSpecEmailLayout(
  options: RailSpecEmailLayoutOptions
): EmailContent {
  const {
    subject,
    badgeText,
    heading,
    introText,
    introHtml,
    sectionLabel,
    highlights,
    ctaLabel,
    ctaUrl,
    includeBroadcastUnsubscribe = false,
    unsubscribeUrl,
    footerReason,
  } = options;

  const safeCtaUrl = sanitizeHref(ctaUrl);

  const highlightRowsHtml = highlights
    .map((item, idx) => {
      const color = BULLET_COLORS[idx % BULLET_COLORS.length];
      const bottomPad = idx === highlights.length - 1 ? 0 : 10;
      const detailHtml = item.detail
        ? ` — ${escapeHtml(item.detail)}`
        : "";
      return `                        <tr>
                          <td width="16" valign="top" style="padding:4px 0;color:${color};font-size:14px;line-height:1;">&#9679;</td>
                          <td style="padding:2px 0 ${bottomPad}px 4px;font-size:13px;line-height:1.5;color:#d4d4d8;">
                            <strong style="color:#ffffff;">${escapeHtml(item.title)}</strong>${detailHtml}
                          </td>
                        </tr>`;
    })
    .join("\n");

  const defaultConfirmationReason =
    "You received this confirmation because you subscribed to RailSpec updates on railspec.dev.";
  const confirmationReason = footerReason?.trim() || defaultConfirmationReason;
  const safeUnsubscribeUrl = unsubscribeUrl ? sanitizeHref(unsubscribeUrl) : null;

  const footerHtml = includeBroadcastUnsubscribe
    ? `You received this update because you subscribed on railspec.dev. No spam, no third-party tracking. <a href="{{{RESEND_UNSUBSCRIBE_URL}}}" style="color:#a1a1aa;text-decoration:underline;">Unsubscribe</a>.`
    : safeUnsubscribeUrl
      ? `${escapeHtml(confirmationReason)} No spam, no third-party tracking. <a href="${safeUnsubscribeUrl}" style="color:#a1a1aa;text-decoration:underline;">Unsubscribe</a>.`
      : `${escapeHtml(confirmationReason)} No spam, no third-party tracking, and you can unsubscribe anytime from any future email.`;

  const senderHtml = `${escapeHtml(SENDER_NAME)}, ${escapeHtml(SENDER_MAILING_ADDRESS)} &middot; <a href="mailto:${SENDER_CONTACT_EMAIL}" style="color:#a1a1aa;text-decoration:underline;">${SENDER_CONTACT_EMAIL}</a>`;

  const footerText = includeBroadcastUnsubscribe
    ? "You received this update because you subscribed on railspec.dev.\nUnsubscribe: {{{RESEND_UNSUBSCRIBE_URL}}}\nRailSpec · https://railspec.dev\n" + SENDER_LINE
    : safeUnsubscribeUrl
      ? `${confirmationReason}\nUnsubscribe: ${unsubscribeUrl!.trim()}\nRailSpec · https://railspec.dev\n` + SENDER_LINE
      : `${confirmationReason}\nNo spam, no third-party tracking, unsubscribe anytime from any future email.\nRailSpec · https://railspec.dev\n` + SENDER_LINE;

  const text = [
    heading,
    "",
    introText,
    "",
    ...highlights.map((item) =>
      item.detail ? `- ${item.title} — ${item.detail}` : `- ${item.title}`
    ),
    "",
    `${ctaLabel}: ${ctaUrl}`,
    "GitHub: https://github.com/loopgain-ai/railspec",
    "npm: https://www.npmjs.com/package/railspec",
    "",
    "---",
    footerText,
  ].join("\n");

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <meta name="supported-color-schemes" content="dark" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#09090b;color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#09090b;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background-color:#111116;border:1px solid #27272a;border-radius:16px;overflow:hidden;">
            <!-- Top gradient accent bar -->
            <tr>
              <td style="height:3px;background:linear-gradient(90deg,#6366f1 0%,#a78bfa 50%,#34d399 100%);font-size:0;line-height:0;">&nbsp;</td>
            </tr>

            <!-- Header -->
            <tr>
              <td style="padding:28px 32px 0 32px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="vertical-align:middle;">
                      <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                        <tr>
                          <td style="vertical-align:middle;padding-right:10px;">
                            <img src="https://railspec.dev/logo-email.png" width="32" height="32" alt="RailSpec" style="display:block;width:32px;height:32px;border-radius:8px;border:0;" />
                          </td>
                          <td style="vertical-align:middle;font-size:16px;font-weight:700;letter-spacing:-0.02em;color:#ffffff;">
                            RailSpec
                          </td>
                        </tr>
                      </table>
                    </td>
                    <td align="right" style="vertical-align:middle;">
                      <span style="display:inline-block;padding:4px 10px;border-radius:999px;background-color:#052e22;border:1px solid #065f46;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:11px;font-weight:600;color:#34d399;letter-spacing:0.04em;">
                        ${escapeHtml(badgeText)}
                      </span>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <!-- Main copy -->
            <tr>
              <td style="padding:24px 32px 0 32px;">
                <h1 style="margin:0;font-size:22px;line-height:1.3;font-weight:700;letter-spacing:-0.02em;color:#ffffff;">
                  ${escapeHtml(heading)}
                </h1>
                <p style="margin:12px 0 0 0;font-size:15px;line-height:1.6;color:#a1a1aa;">
                  ${introHtml ?? escapeHtml(introText)}
                </p>
              </td>
            </tr>

            <!-- Spec-style inset block -->
            <tr>
              <td style="padding:22px 32px 0 32px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#09090b;border:1px solid #27272a;border-radius:12px;">
                  <tr>
                    <td style="padding:14px 18px;border-bottom:1px solid #1f1f24;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:11px;color:#71717a;letter-spacing:0.04em;">
                      ${escapeHtml(sectionLabel)}
                    </td>
                  </tr>
                  <tr>
                    <td style="padding:14px 18px;">
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${highlightRowsHtml}
                      </table>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <!-- CTA button -->
            <tr>
              <td style="padding:24px 32px 0 32px;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="border-radius:10px;background-color:#4f46e5;">
                      <a href="${safeCtaUrl}" style="display:inline-block;padding:12px 20px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px;">
                        ${escapeHtml(ctaLabel)} &rarr;
                      </a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <!-- Secondary links -->
            <tr>
              <td style="padding:18px 32px 28px 32px;font-size:13px;color:#71717a;">
                <a href="https://github.com/loopgain-ai/railspec" style="color:#a1a1aa;text-decoration:underline;">GitHub</a>
                &nbsp;&middot;&nbsp;
                <a href="https://www.npmjs.com/package/railspec" style="color:#a1a1aa;text-decoration:underline;">npm</a>
                &nbsp;&middot;&nbsp;
                <a href="https://railspec.dev" style="color:#a1a1aa;text-decoration:underline;">railspec.dev</a>
              </td>
            </tr>

            <!-- Footer -->
            <tr>
              <td style="padding:18px 32px;background-color:#0c0c10;border-top:1px solid #1f1f24;font-size:12px;line-height:1.55;color:#71717a;">
                ${footerHtml}
                <br /><br />
                ${senderHtml}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, html, text };
}

export function buildConfirmationEmail(options?: {
  unsubscribeUrl?: string;
}): ConfirmationEmailContent {
  return buildRailSpecEmailLayout({
    subject: "You're subscribed to RailSpec updates",
    badgeText: "CONFIRMED",
    heading: "You're subscribed to RailSpec updates",
    introText:
      "Thanks for signing up on railspec.dev. You'll only hear from us when there's something genuinely worth shipping.",
    introHtml:
      'Thanks for signing up on <a href="https://railspec.dev" style="color:#a5b4fc;text-decoration:none;">railspec.dev</a>. You\'ll only hear from us when there\'s something genuinely worth shipping.',
    sectionLabel: "intent.yaml · WHAT YOU'LL RECEIVE",
    highlights: [
      {
        title: "Release notes & CLI updates",
        detail: "new railspec versions, MCP tools, and IR improvements.",
      },
      {
        title: "Agent integrations",
        detail:
          "updates for Antigravity, Claude Code, Codex, and Cursor workflows.",
      },
      {
        title: "Hosted & team features",
        detail:
          "early updates as shared specs and team guardrails roll out.",
      },
    ],
    ctaLabel: "Launch RailSpec Studio",
    ctaUrl: "https://railspec.dev",
    includeBroadcastUnsubscribe: false,
    unsubscribeUrl: options?.unsubscribeUrl,
  });
}

export function buildNewSubscriberNotificationEmail(
  subscriberEmail: string
): EmailContent {
  return buildRailSpecEmailLayout({
    subject: `New RailSpec subscriber: ${subscriberEmail}`,
    badgeText: "NEW SIGNUP",
    heading: "New RailSpec subscriber",
    introText: `${subscriberEmail} just subscribed to RailSpec updates on railspec.dev.`,
    sectionLabel: "SIGNUP DETAILS",
    highlights: [
      {
        title: "Subscriber",
        detail: subscriberEmail,
      },
      {
        title: "Source",
        detail: "railspec.dev landing page (/api/subscribe)",
      },
    ],
    ctaLabel: "Open Resend Audience",
    ctaUrl: "https://resend.com/audiences",
    includeBroadcastUnsubscribe: false,
  });
}

export function buildTeamsWaitlistConfirmationEmail(options?: {
  includeUpdates?: boolean;
  unsubscribeUrl?: string;
}): ConfirmationEmailContent {
  const includeUpdates = options?.includeUpdates === true;
  const introText = includeUpdates
    ? "Thanks for joining the RailSpec Teams Early Access list on railspec.dev. We're onboarding engineering teams in batches and will reach out as spots open. Since you opted in, you'll also get general RailSpec release notes."
    : "Thanks for joining the RailSpec Teams Early Access list on railspec.dev. We're onboarding engineering teams in batches and will reach out as spots open.";
  const introHtml = includeUpdates
    ? 'Thanks for joining the RailSpec Teams Early Access list on <a href="https://railspec.dev" style="color:#a5b4fc;text-decoration:none;">railspec.dev</a>. We\'re onboarding engineering teams in batches and will reach out as spots open. Since you opted in, you\'ll also get general RailSpec release notes.'
    : 'Thanks for joining the RailSpec Teams Early Access list on <a href="https://railspec.dev" style="color:#a5b4fc;text-decoration:none;">railspec.dev</a>. We\'re onboarding engineering teams in batches and will reach out as spots open.';

  return buildRailSpecEmailLayout({
    subject: "You're on the RailSpec Teams Early Access list",
    badgeText: "TEAMS EARLY ACCESS",
    heading: "You're on the Teams Early Access list",
    introText,
    introHtml,
    sectionLabel: "intent.yaml · WHAT'S COMING IN TEAMS",
    highlights: [
      {
        title: "Shared org guardrail packs",
        detail: "across repos, with version & adoption tracking.",
      },
      {
        title: "GitHub PR Drift Bot",
        detail:
          "silent when clean, flags drift & lets reviewers approve with /railspec ack.",
      },
      {
        title: "Slack approval prompts",
        detail: "for risky actions with auto-expiring signed waivers.",
      },
      {
        title: "30–90 day searchable team audit log",
        detail: "with CSV/JSON export.",
      },
      {
        title: "Hosted Studio",
        detail:
          "with Git sync, BYOK, and free Stakeholder Reviewers (PM, Finance, Security).",
      },
      {
        title: "Zero lock-in",
        detail:
          "local intent.yaml, lockfiles & hooks keep working even offline.",
      },
    ],
    ctaLabel: "Explore RailSpec Studio",
    ctaUrl: "https://railspec.dev",
    includeBroadcastUnsubscribe: false,
    unsubscribeUrl: options?.unsubscribeUrl,
    footerReason:
      "You received this confirmation because you joined the RailSpec Teams Early Access list on railspec.dev.",
  });
}

export function buildNewTeamsLeadNotificationEmail(
  lead: TeamsLeadEmailInput
): EmailContent {
  const subjectSuffix = lead.company ? ` (${lead.company})` : "";
  return buildRailSpecEmailLayout({
    subject: `New RailSpec Teams lead: ${lead.email}${subjectSuffix}`,
    badgeText: "TEAMS LEAD",
    heading: "New RailSpec Teams Early Access signup",
    introText: `${lead.email} joined the RailSpec Teams Early Access list on railspec.dev.`,
    sectionLabel: "LEAD DETAILS",
    highlights: [
      {
        title: "Email",
        detail: lead.email,
      },
      {
        title: "Company",
        detail: lead.company || "Not provided",
      },
      {
        title: "Role",
        detail: lead.role || "Not provided",
      },
      {
        title: "Team size",
        detail: lead.teamSize || "Not provided",
      },
      {
        title: "Release notes opt-in",
        detail: lead.includeUpdates ? "Yes (also added to updates)" : "No (Teams only)",
      },
    ],
    ctaLabel: "Open Resend Audiences",
    ctaUrl: "https://resend.com/audiences",
    includeBroadcastUnsubscribe: false,
  });
}

export function buildReleaseUpdateEmail(
  input: ReleaseUpdateEmailInput
): EmailContent {
  const normalizedVersion = input.version.startsWith("v")
    ? input.version
    : `v${input.version}`;
  const heading = input.headline?.trim() || `RailSpec ${normalizedVersion} is out`;
  const releaseUrl =
    input.releaseUrl?.trim() ||
    `https://github.com/loopgain-ai/railspec/releases/tag/${normalizedVersion}`;
  const ctaLabel =
    input.ctaLabel?.trim() || `Read the ${normalizedVersion} release notes`;

  return buildRailSpecEmailLayout({
    subject: heading,
    badgeText: `RELEASE ${normalizedVersion.toUpperCase()}`,
    heading,
    introText: input.summary,
    sectionLabel: `intent.yaml · WHAT'S NEW IN ${normalizedVersion}`,
    highlights: input.highlights,
    ctaLabel,
    ctaUrl: releaseUrl,
    includeBroadcastUnsubscribe: input.isBroadcast ?? true,
  });
}
