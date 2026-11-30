/**
 * CAPTCHA (Cloudflare Turnstile) for the public auth forms: sign-up, "forgot password", and password
 * sign-in after a few failures (app/api/auth/{register,forgot-password,login}).
 *
 * Enabled only when BOTH keys are set:
 *   TURNSTILE_SECRET_KEY            server-side secret (siteverify)
 *   NEXT_PUBLIC_TURNSTILE_SITE_KEY  public site key the widget renders with
 * Otherwise every check passes and the forms look exactly as before. The widget script and its frame
 * come from https://challenges.cloudflare.com, which next.config.ts allows in the CSP when the site key
 * is set at build time.
 *
 * The browser sends the widget's token as `captchaToken`; the server verifies it once with siteverify
 * (tokens are single use and valid for 300 s) and checks the widget's action matches the form.
 * Verification fails closed: if Cloudflare can't be reached the form asks the person to try again.
 * https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 */
import { NextResponse } from "next/server";

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const TURNSTILE_SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** Password sign-in asks for a CAPTCHA after this many failures for one email from one network. */
export const CAPTCHA_AFTER_LOGIN_FAILURES = 3;
/** …or after this many failures from one network across emails (password spraying). */
export const CAPTCHA_AFTER_IP_FAILURES = 10;

export type CaptchaAction = "signup" | "forgot_password" | "login";

export type CaptchaResult =
  | { ok: true; skipped: boolean }
  | { ok: false; reason: "missing" | "invalid" | "unavailable"; codes?: string[] };

export function captchaEnabled(): boolean {
  return Boolean(process.env.TURNSTILE_SECRET_KEY?.trim() && process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim());
}

/** The site key for the widget, or null when CAPTCHA is off (both keys are needed). */
export function turnstileSiteKey(): string | null {
  return captchaEnabled() ? process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY!.trim() : null;
}

/** Reads `captchaToken` from a parsed JSON body. */
export function captchaTokenFrom(body: unknown): string | null {
  const t = body && typeof body === "object" ? (body as { captchaToken?: unknown }).captchaToken : null;
  return typeof t === "string" && t.trim() ? t.trim() : null;
}

/**
 * Verifies a Turnstile token for `action`. When CAPTCHA is off, returns { ok: true, skipped: true }.
 * Never logs the token or the secret.
 */
export async function verifyCaptcha(
  token: string | null | undefined,
  opts: { action: CaptchaAction; ip?: string | null; fetch?: typeof fetch; timeoutMs?: number }
): Promise<CaptchaResult> {
  if (!captchaEnabled()) return { ok: true, skipped: true };
  // Turnstile tokens are at most 2048 characters.
  if (!token || token.length > 2048) return { ok: false, reason: "missing" };
  const form = new URLSearchParams({ secret: process.env.TURNSTILE_SECRET_KEY!.trim(), response: token });
  if (opts.ip && opts.ip !== "unknown") form.set("remoteip", opts.ip);
  let body: { success?: boolean; action?: string; "error-codes"?: string[] };
  try {
    const res = await (opts.fetch ?? fetch)(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    if (!res.ok) return { ok: false, reason: "unavailable" };
    body = (await res.json()) as typeof body;
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  const codes = Array.isArray(body["error-codes"]) ? body["error-codes"].filter((c): c is string => typeof c === "string") : [];
  if (body.success !== true) {
    // Our own misconfiguration (bad secret) is not the visitor's fault.
    if (codes.some((c) => c === "missing-input-secret" || c === "invalid-input-secret" || c === "internal-error")) {
      console.error("[captcha] Turnstile rejected the server configuration:", codes.join(","));
      return { ok: false, reason: "unavailable", codes };
    }
    return { ok: false, reason: "invalid", codes };
  }
  // A token solved for another form (e.g. a sign-in widget replayed on sign-up) doesn't count.
  if (body.action && body.action !== opts.action) return { ok: false, reason: "invalid", codes: ["action-mismatch"] };
  return { ok: true, skipped: false };
}

/** The JSON error for a failed check: code "captcha_required" tells the form to show (or reset) the widget. */
export function captchaErrorResponse(result: Exclude<CaptchaResult, { ok: true }>): NextResponse {
  const unavailable = result.reason === "unavailable";
  return NextResponse.json(
    {
      success: false,
      error: unavailable
        ? "We couldn't check that you're human right now. Try again in a moment."
        : result.reason === "missing"
          ? "Confirm you're human, then try again."
          : "The human check expired or didn't pass. Try it again.",
      code: "captcha_required",
      version: "v1",
    },
    { status: unavailable ? 503 : 400 }
  );
}
