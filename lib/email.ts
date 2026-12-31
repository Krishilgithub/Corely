/**
 * Transactional email behind one small interface.
 *
 * Pick the transport with EMAIL_PROVIDER:
 *   - resend: Resend's HTTP API (RESEND_API_KEY). Recommended for production:
 *             verified sending domain, DKIM, bounce handling in the Resend dashboard.
 *   - smtp:   any SMTP server via nodemailer (SMTP_HOST/SMTP_PORT/SMTP_SECURE/SMTP_USER/SMTP_PASS).
 *             The legacy EMAIL_USER/EMAIL_PASS pair still works and means Gmail SMTP.
 *   - log:    development only. Writes the email to the server log instead of sending it
 *             (`success: true, delivered: false`). In production it refuses (`success: false`).
 * When EMAIL_PROVIDER is unset it is inferred: RESEND_API_KEY → resend, SMTP settings → smtp,
 * otherwise `log` in development and "not configured" in production.
 *
 * EMAIL_FROM sets the sender (e.g. `Noviant <no-reply@noviant.krishilagrawal.dev>`).
 * Every template escapes the values it interpolates.
 */
import nodemailer from "nodemailer";
import { appUrl, DEFAULT_APP_URL } from "@/lib/app-url";
import { brandLight } from "@/lib/theme/brand-tokens";

export type EmailProviderName = "resend" | "smtp" | "log";
type Env = Record<string, string | undefined>;

export interface EmailMessage {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
}

export type EmailResult =
  | { success: true; provider: EmailProviderName; id?: string; delivered: boolean }
  | { success: false; provider?: EmailProviderName; error: Error };

const RESEND_ENDPOINT = "https://api.resend.com/emails";

// ── Escaping and templates ───────────────────────────────────────────────

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escapes text for use inside HTML element content or a quoted attribute. */
export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/** Only http(s) links may go into an href; anything else becomes "#". */
export function safeUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : "#";
  } catch {
    return "#";
  }
}

function appHost(): string {
  try {
    return new URL(appUrl()).hostname;
  } catch {
    return new URL(DEFAULT_APP_URL).hostname;
  }
}

/** Wraps body HTML in the shared Noviant email layout. `bodyHtml` must already be escaped. */
export function renderLayout(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#fafafa;">
  <div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e4e4e7;border-radius:12px;padding:32px;color:#18181b;">
    <h2 style="margin:0 0 16px;font-size:20px;">${escapeHtml(title)}</h2>
    ${bodyHtml}
    <hr style="border:0;border-top:1px solid #e4e4e7;margin:24px 0;" />
    <p style="color:#a1a1aa;font-size:12px;margin:0;">Noviant · ${escapeHtml(appHost())}</p>
  </div>
</body></html>`;
}

function button(label: string, href: string): string {
  return `<a href="${escapeHtml(safeUrl(href))}" style="display:inline-block;padding:12px 24px;background-color:${brandLight.fill};color:${brandLight.fg};text-decoration:none;border-radius:6px;font-weight:600;margin:16px 0;">${escapeHtml(label)}</a>`;
}

export function passwordResetTemplate(resetLink: string): { subject: string; html: string; text: string } {
  const subject = "Reset your Noviant password";
  const html = renderLayout(
    "Reset your password",
    `<p>We received a request to reset the password for your Noviant account.</p>
    <p>Click the button below to choose a new password. The link expires in 1 hour.</p>
    ${button("Reset password", resetLink)}
    <p style="color:#71717a;font-size:14px;">If you didn't request this, you can safely ignore this email.</p>`,
  );
  const text = `Reset your Noviant password\n\nOpen this link to choose a new password (expires in 1 hour):\n${safeUrl(resetLink)}\n\nIf you didn't request this, you can ignore this email.`;
  return { subject, html, text };
}

export function inviteTemplate(opts: {
  inviterName?: string | null;
  workspaceName?: string | null;
  link: string;
}): { subject: string; html: string; text: string } {
  const who = opts.inviterName?.trim() || "A teammate";
  const where = opts.workspaceName?.trim() || "their Noviant workspace";
  const subject = `You've been invited to ${opts.workspaceName?.trim() || "Noviant"}`;
  const html = renderLayout(
    "You're invited to Noviant",
    `<p>${escapeHtml(who)} invited you to join <strong>${escapeHtml(where)}</strong> on Noviant.</p>
    <p>Set your password to get started:</p>
    ${button("Accept invite", opts.link)}
    <p style="color:#71717a;font-size:14px;">If you weren't expecting this, you can ignore this email.</p>`,
  );
  const text = `${who} invited you to join ${where} on Noviant.\n\nAccept the invite:\n${safeUrl(opts.link)}`;
  return { subject, html, text };
}

/** Plain-text fallback from HTML, for providers that want both. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, "$2 ($1)")
    .replace(/<br\s*\/?>|<\/(p|div|h[1-6]|li|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

// ── Provider selection ───────────────────────────────────────────────────

/** Which provider is in use, from env. Returns null when email is not configured. */
export function resolveProvider(env: Env = process.env): EmailProviderName | null {
  const explicit = env.EMAIL_PROVIDER?.trim().toLowerCase();
  if (explicit) {
    if (explicit === "resend" || explicit === "smtp" || explicit === "log") return explicit;
    throw new Error(`EMAIL_PROVIDER must be resend, smtp or log (got "${explicit}")`);
  }
  if (env.RESEND_API_KEY) return "resend";
  if (env.SMTP_HOST || (env.EMAIL_USER && env.EMAIL_PASS)) return "smtp";
  if (env.NODE_ENV !== "production") return "log";
  return null;
}

function defaultFrom(env: Env): string {
  if (env.EMAIL_FROM) return env.EMAIL_FROM;
  // Legacy Gmail SMTP must send as the authenticated account.
  if (!env.SMTP_HOST && env.EMAIL_USER) return `"Noviant" <${env.EMAIL_USER}>`;
  return `Noviant <no-reply@${appHost()}>`;
}

function maskRecipient(to: string): string {
  const at = to.lastIndexOf("@");
  return at > 0 ? `***${to.slice(at)}` : "***";
}

// ── Transports ───────────────────────────────────────────────────────────

async function sendViaResend(msg: EmailMessage & { text: string }, from: string, env: Env): Promise<EmailResult> {
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) return { success: false, provider: "resend", error: new Error("RESEND_API_KEY is not set") };

  const res = await fetch(RESEND_ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: Array.isArray(msg.to) ? msg.to : [msg.to],
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
      ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
    }),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
  if (!res.ok) {
    // Resend error bodies are { statusCode, name, message } and never echo the API key.
    return {
      success: false,
      provider: "resend",
      error: new Error(`Resend rejected the email (${res.status}${body.name ? ` ${body.name}` : ""}): ${body.message ?? "unknown error"}`),
    };
  }
  return { success: true, provider: "resend", id: body.id, delivered: true };
}

type SmtpTransport = Pick<ReturnType<typeof nodemailer.createTransport>, "sendMail">;
let smtpTransport: { key: string; transport: SmtpTransport } | null = null;
let testTransport: SmtpTransport | null = null;

function getSmtpTransport(env: Env): SmtpTransport {
  if (testTransport) return testTransport;
  const key = [env.SMTP_HOST, env.SMTP_PORT, env.SMTP_SECURE, env.SMTP_USER, env.EMAIL_USER].join("|");
  if (smtpTransport?.key === key) return smtpTransport.transport;
  const transport = env.SMTP_HOST
    ? nodemailer.createTransport({
        host: env.SMTP_HOST,
        port: Number(env.SMTP_PORT || 587),
        secure: env.SMTP_SECURE ? env.SMTP_SECURE === "true" : Number(env.SMTP_PORT) === 465,
        auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
      })
    : nodemailer.createTransport({ service: "gmail", auth: { user: env.EMAIL_USER, pass: env.EMAIL_PASS } });
  smtpTransport = { key, transport };
  return transport;
}

/** Test hook: replace the SMTP transport. */
export function __setSmtpTransportForTests(transport: SmtpTransport | null) {
  testTransport = transport;
}

async function sendViaSmtp(msg: EmailMessage & { text: string }, from: string, env: Env): Promise<EmailResult> {
  if (!env.SMTP_HOST && !(env.EMAIL_USER && env.EMAIL_PASS)) {
    return { success: false, provider: "smtp", error: new Error("SMTP is not configured: set SMTP_HOST (or EMAIL_USER and EMAIL_PASS)") };
  }
  const info = await getSmtpTransport(env).sendMail({ from, to: msg.to, subject: msg.subject, html: msg.html, text: msg.text, replyTo: msg.replyTo });
  return { success: true, provider: "smtp", id: info?.messageId, delivered: true };
}

function sendViaLog(msg: EmailMessage & { text: string }, env: Env): EmailResult {
  const recipients = (Array.isArray(msg.to) ? msg.to : [msg.to]).map(maskRecipient).join(", ");
  if (env.NODE_ENV === "production") {
    // Never print bodies (reset links carry tokens) outside development, and
    // never report success for an email nobody will receive.
    console.warn(`[email:log] EMAIL_PROVIDER=log in production. Not sent: "${msg.subject}" to ${recipients}`);
    return { success: false, provider: "log", error: new Error("EMAIL_PROVIDER=log does not send email in production") };
  }
  console.info(`[email:log] Not sent (EMAIL_PROVIDER=log). To: ${recipients}\nSubject: ${msg.subject}\n\n${msg.text}\n`);
  return { success: true, provider: "log", delivered: false };
}

// ── Public API ───────────────────────────────────────────────────────────

/**
 * Sends an email through the configured provider. Never throws: returns
 * `{ success: false, error }` so callers can tell the user it did not go out.
 *
 * Also accepts the legacy positional form `sendEmail(to, subject, html)`.
 */
export async function sendEmail(message: EmailMessage): Promise<EmailResult>;
export async function sendEmail(to: string, subject: string, html: string): Promise<EmailResult>;
export async function sendEmail(a: EmailMessage | string, subject?: string, html?: string): Promise<EmailResult> {
  const env = process.env;
  const msg: EmailMessage = typeof a === "string" ? { to: a, subject: subject ?? "", html: html ?? "" } : a;

  let provider: EmailProviderName | null;
  try {
    provider = resolveProvider(env);
  } catch (err) {
    return { success: false, error: err as Error };
  }
  if (!provider) {
    return {
      success: false,
      error: new Error("Email is not configured: set EMAIL_PROVIDER and RESEND_API_KEY (or SMTP settings)"),
    };
  }

  const recipients = Array.isArray(msg.to) ? msg.to : [msg.to];
  if (recipients.length === 0 || recipients.some((r) => !/^[^\s@<>]+@[^\s@<>]+$/.test(r))) {
    return { success: false, provider, error: new Error("Invalid recipient address") };
  }
  if (/[\r\n]/.test(msg.subject)) {
    return { success: false, provider, error: new Error("Subject must be a single line") };
  }

  const full = { ...msg, text: msg.text ?? htmlToText(msg.html) };
  try {
    if (provider === "log") return sendViaLog(full, env);
    const from = defaultFrom(env);
    return provider === "resend" ? await sendViaResend(full, from, env) : await sendViaSmtp(full, from, env);
  } catch (err) {
    const error = err instanceof Error ? err : new Error("Email send failed");
    console.error(`[email] ${provider} send failed: ${error.message}`);
    return { success: false, provider, error };
  }
}

export async function sendPasswordResetEmail(to: string, resetLink: string): Promise<EmailResult> {
  return sendEmail({ to, ...passwordResetTemplate(resetLink) });
}

export async function sendInviteEmail(
  to: string,
  opts: { inviterName?: string | null; workspaceName?: string | null; link: string },
): Promise<EmailResult> {
  return sendEmail({ to, ...inviteTemplate(opts) });
}
