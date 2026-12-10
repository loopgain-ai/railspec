export const DEFAULT_FROM_EMAIL = "RailSpec <updates@railspec.dev>";

export interface ConfirmationEmailContent {
  subject: string;
  html: string;
  text: string;
}

export function buildConfirmationEmail(): ConfirmationEmailContent {
  const subject = "You're subscribed to RailSpec updates";

  const text = [
    "You're subscribed to RailSpec updates.",
    "",
    "Thanks for signing up on railspec.dev. You'll receive:",
    "- Release notes & CLI/MCP updates for RailSpec and intent.yaml",
    "- New coding-agent integrations (Antigravity, Claude Code, Codex, Cursor)",
    "- Updates on upcoming hosted & team features",
    "",
    "Launch RailSpec Studio: https://railspec.dev",
    "GitHub: https://github.com/loopgain-ai/railspec",
    "npm: https://www.npmjs.com/package/railspec",
    "",
    "---",
    "You received this confirmation because you subscribed on railspec.dev.",
    "No spam, no third-party tracking, unsubscribe anytime from any future update.",
    "RailSpec · https://railspec.dev",
  ].join("\n");

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <meta name="supported-color-schemes" content="dark" />
    <title>${subject}</title>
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
                        CONFIRMED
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
                  You're subscribed to RailSpec updates
                </h1>
                <p style="margin:12px 0 0 0;font-size:15px;line-height:1.6;color:#a1a1aa;">
                  Thanks for signing up on <a href="https://railspec.dev" style="color:#a5b4fc;text-decoration:none;">railspec.dev</a>. You'll only hear from us when there's something genuinely worth shipping.
                </p>
              </td>
            </tr>

            <!-- Spec-style inset block -->
            <tr>
              <td style="padding:22px 32px 0 32px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#09090b;border:1px solid #27272a;border-radius:12px;">
                  <tr>
                    <td style="padding:14px 18px;border-bottom:1px solid #1f1f24;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:11px;color:#71717a;letter-spacing:0.04em;">
                      intent.yaml · WHAT YOU'LL RECEIVE
                    </td>
                  </tr>
                  <tr>
                    <td style="padding:14px 18px;">
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                        <tr>
                          <td width="16" valign="top" style="padding:4px 0;color:#38bdf8;font-size:14px;line-height:1;">&#9679;</td>
                          <td style="padding:2px 0 10px 4px;font-size:13px;line-height:1.5;color:#d4d4d8;">
                            <strong style="color:#ffffff;">Release notes &amp; CLI updates</strong> — new <code style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;color:#a5b4fc;">railspec</code> versions, MCP tools, and IR improvements.
                          </td>
                        </tr>
                        <tr>
                          <td width="16" valign="top" style="padding:4px 0;color:#a78bfa;font-size:14px;line-height:1;">&#9679;</td>
                          <td style="padding:2px 0 10px 4px;font-size:13px;line-height:1.5;color:#d4d4d8;">
                            <strong style="color:#ffffff;">Agent integrations</strong> — updates for Antigravity, Claude Code, Codex, and Cursor workflows.
                          </td>
                        </tr>
                        <tr>
                          <td width="16" valign="top" style="padding:4px 0;color:#34d399;font-size:14px;line-height:1;">&#9679;</td>
                          <td style="padding:2px 0 0 4px;font-size:13px;line-height:1.5;color:#d4d4d8;">
                            <strong style="color:#ffffff;">Hosted &amp; team features</strong> — early updates as shared specs and team guardrails roll out.
                          </td>
                        </tr>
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
                      <a href="https://railspec.dev" style="display:inline-block;padding:12px 20px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px;">
                        Launch RailSpec Studio &rarr;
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
                You received this confirmation because you subscribed to RailSpec updates on railspec.dev. No spam, no third-party tracking, and you can unsubscribe anytime from any future update.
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
