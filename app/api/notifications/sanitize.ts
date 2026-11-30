/**
 * Notification text is often built from an error (a sync that failed, a token that expired).
 * Raw errors can carry access tokens, signed URLs, stack traces or database internals, and a
 * broadcast is shown to everyone in the workspace. Everything shown passes through here.
 */

const MAX_LENGTH = 300;

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  // Authorization headers and "token=…" style pairs.
  [/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]"],
  [/\b(access_token|refresh_token|id_token|client_secret|api[_-]?key|apikey|password|secret|token|code|sig|signature|key)=([^&\s"']+)/gi, "$1=[redacted]"],
  [/"(access_token|refresh_token|id_token|client_secret|api_key|password|secret)"\s*:\s*"[^"]*"/gi, '"$1":"[redacted]"'],
  // Provider token formats.
  [/\bxox[abposr]-[A-Za-z0-9-]{8,}/g, "[redacted]"], // Slack
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[redacted]"], // GitHub
  [/\bya29\.[A-Za-z0-9._-]{10,}/g, "[redacted]"], // Google access token
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "[redacted]"], // Google API key
  [/\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{10,}/g, "[redacted]"], // Stripe
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "[redacted]"], // OpenAI / Anthropic style
  [/\blin_(api|oauth)_[A-Za-z0-9]{16,}/g, "[redacted]"], // Linear
  [/\b(secret|ntn)_[A-Za-z0-9]{20,}/g, "[redacted]"], // Notion
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[redacted]"], // JWT
  // Connection strings with credentials.
  [/\b(postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/[^\s]+/gi, "$1://[redacted]"],
  // Query strings of URLs (signed links, tokens in the URL).
  [/(https?:\/\/[^\s?#"']+)\?[^\s"']*/gi, "$1"],
  // Long opaque strings (hex or base64 blobs) are almost never meant for people.
  [/\b[A-Fa-f0-9]{40,}\b/g, "[redacted]"],
  [/\b(?=[A-Za-z0-9+_]*\d)(?=[A-Za-z0-9+_]*[A-Za-z])[A-Za-z0-9+_]{40,}={0,2}/g, "[redacted]"],
];

/** Database and runtime errors that mean nothing to people and can leak internals. */
const INTERNAL_ERROR = /(prisma|invalid `|\binvocation\b|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|violates .* constraint|duplicate key|relation ".*" does not exist|syntax error at or near)/i;

export function sanitizeNotificationText(input: string | null | undefined): string {
  if (!input) return "";
  // Drop stack frames and fold a multi-line error dump onto one line.
  let text = String(input)
    .split(/\r?\n/)
    .filter((line) => !/^\s*at\s+\S+/.test(line))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  if (INTERNAL_ERROR.test(text)) {
    // Keep any human lead-in ("Slack sync failed: …") and drop the internal part.
    const lead = text.split(/:\s/)[0];
    text = lead && lead.length < 120 && !INTERNAL_ERROR.test(lead) ? `${lead}: an internal error occurred.` : "An internal error occurred.";
  }

  for (const [pattern, replacement] of SECRET_PATTERNS) {
    text = text.replace(pattern, replacement);
  }

  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1).trimEnd()}…` : text;
}
