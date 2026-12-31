"use client";

import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { postLoginPath } from "../lib/auth-context";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { Loader2, ArrowLeft, ArrowRight, Eye, EyeOff, CheckCircle, AlertCircle, KeyRound } from "lucide-react";
import Link from "next/link";
import CorelyLogo from "@/components/icons/corely-logo";
import { useIsCompact } from "@/lib/mobile";
import { advanceOnEnter, emailInputProps, keepSubmitInView } from "./phone-form";
import { Turnstile, useCaptchaSiteKey } from "./turnstile";
import { AuthLayout } from "./auth-layout";
import "./login.css";

// Short fade when switching between the sign-in and reset views.
// AnimatePresence uses initial={false}, so nothing animates on first page load.
const viewMotion = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -8 },
  transition: { duration: 0.2, ease: "easeOut" as const },
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const bannerMotion = {
  initial: { opacity: 0, y: -4 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0 },
  transition: { duration: 0.15 },
};

/* Error banner. On phones it sits just above the submit button, where the eye already is. */
function ErrorBanner({ error, id }: { error: string | null; id?: string }) {
  return (
    <AnimatePresence>
      {error && (
        <motion.div {...bannerMotion} className="auth-banner auth-banner--error" role="alert" id={id}>
          <span className="auth-banner__icon" aria-hidden="true">
            <AlertCircle size={14} />
          </span>
          <span className="auth-banner__text">{error}</span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

type SignInResult = { kind: "done"; next: string } | { kind: "sso"; message: string; ssoUrl: string };

/** A failed sign-in; `captcha` means the next try needs the human check (lib/captcha.ts). */
class SignInError extends Error {
  constructor(message: string, readonly captcha = false) {
    super(message);
  }
}

/** Adds the page's `next` to an SSO start URL, so SSO lands where the person was going. */
function withNext(url: string): string {
  if (typeof window === "undefined") return url;
  const next = new URLSearchParams(window.location.search).get("next");
  return next ? `${url}&next=${encodeURIComponent(next)}` : url;
}

/**
 * Password sign-in. The server may answer: signed in; "two-factor code needed" (an MFA pending
 * session, go to /login/mfa); or "your company uses SSO" (403 sso_required). Throws with a message
 * that can be shown on the page.
 */
async function passwordSignIn(email: string, password: string, captchaToken: string | null): Promise<SignInResult> {
  let res: Response;
  try {
    res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, ...(captchaToken ? { captchaToken } : {}) }),
    });
  } catch {
    throw new Error("Couldn't reach Noviant. Check your connection and try again.");
  }
  const body = (await res.json().catch(() => null)) as
    | { data?: { mfaRequired?: string; user?: unknown }; error?: string; code?: string; ssoUrl?: string }
    | null;
  const next = postLoginPath(window.location.search);
  if (res.ok && body?.data?.mfaRequired) return { kind: "done", next: `/login/mfa?next=${encodeURIComponent(next)}` };
  if (res.ok && body?.data?.user) return { kind: "done", next };
  if (res.status === 403 && body?.code === "sso_required" && body.ssoUrl) {
    return { kind: "sso", message: body.error || "Your company signs in with single sign-on.", ssoUrl: body.ssoUrl };
  }
  if (body?.code === "captcha_required") {
    throw new SignInError(res.status === 401 ? "That email and password don't match. Confirm you're human, then try again." : body.error || "Confirm you're human, then try again.", true);
  }
  if (res.status === 401 || res.status === 400) throw new Error("That email and password don't match. Check them and try again.");
  if (res.status === 429) throw new Error(body?.error || "Too many sign-in attempts. Wait 15 minutes and try again.");
  if (res.status === 403) throw new Error(body?.error || "This account has been deactivated. Ask a workspace admin to restore it.");
  throw new Error("Sign-in isn't working right now. Try again in a moment.");
}

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Set when the email's company enforces single sign-on: where to continue.
  const [ssoUrl, setSsoUrl] = useState<string | null>(null);
  const [isForgotPassword, setIsForgotPassword] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const compact = useIsCompact();
  // Human check (Turnstile, only when configured): always on the reset form, on sign-in after failures.
  const captchaOn = useCaptchaSiteKey() !== null;
  const [loginCaptcha, setLoginCaptcha] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);

  // Moving between the sign-in and reset views starts at the top of the page.
  useEffect(() => {
    if (compact) window.scrollTo(0, 0);
  }, [isForgotPassword, compact]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError("Enter your email and password.");
      return;
    }
    if (!EMAIL_RE.test(email.trim())) {
      setError("Enter a valid email address, like you@company.com.");
      return;
    }
    if (captchaOn && loginCaptcha && !captchaToken) {
      setError("Confirm you're human, then sign in.");
      return;
    }
    setError(null);
    setSsoUrl(null);
    setIsSubmitting(true);
    try {
      const result = await passwordSignIn(email.trim(), password, loginCaptcha ? captchaToken : null);
      if (result.kind === "sso") {
        setError(result.message);
        setSsoUrl(result.ssoUrl);
        return;
      }
      // A full page load, so the dashboard starts with the new session (and the right workspace).
      window.location.assign(result.next);
    } catch (err) {
      if (err instanceof SignInError && err.captcha && captchaOn) setLoginCaptcha(true);
      setError(errorMessage(err, "Sign-in failed. Try again."));
    } finally {
      setIsSubmitting(false);
      // Tokens are single use.
      if (loginCaptcha) setCaptchaReset((n) => n + 1);
    }
  };

  const ssoHref = () => {
    const p = new URLSearchParams();
    if (email.trim()) p.set("email", email.trim());
    const next = new URLSearchParams(window.location.search).get("next");
    if (next) p.set("next", next);
    const q = p.toString();
    return `/login/sso${q ? `?${q}` : ""}`;
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      setError("Enter the email you sign in with.");
      return;
    }
    if (!EMAIL_RE.test(email.trim())) {
      setError("Enter a valid email address, like you@company.com.");
      return;
    }
    if (captchaOn && !captchaToken) {
      setError("Confirm you're human, then send the link.");
      return;
    }
    setError(null);
    setIsSubmitting(true);
    try {
      await apiFetch("/api/auth/forgot-password", { method: "POST", json: { email: email.trim(), ...(captchaToken ? { captchaToken } : {}) } });
      setResetSent(true);
    } catch (err) {
      setError(errorMessage(err, "We couldn't send the reset email. Try again in a moment."));
      setCaptchaReset((n) => n + 1);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthLayout
      back={
        <Link href="/" className="auth-back-link">
          <ArrowLeft size={16} /> Back to Home
        </Link>
      }
    >
      <AnimatePresence mode="wait" initial={false}>
        {!isForgotPassword ? (
          <motion.div key="login" className="auth-shell" {...viewMotion}>
            <Link href="/" className="auth-brand">
              <span className="auth-logo-tile">
                <CorelyLogo size={32} />
              </span>
              <span className="auth-wordmark">Noviant</span>
            </Link>

            <div className="auth-heading">
              <h1 className="auth-title">Welcome back</h1>
              <p className="auth-subtitle">Sign in to your enterprise workspace</p>
            </div>

            <div className="auth-card">
              {/* Error Banner */}
              {!compact && <ErrorBanner error={error} id="login-error" />}

              <form className="auth-form" onSubmit={handleSubmit} onFocus={keepSubmitInView} onKeyDown={advanceOnEnter} noValidate aria-describedby={error ? "login-error" : undefined}>
                <div className="auth-field">
                  <label htmlFor="email" className="auth-label">Work Email</label>
                  <input
                    id="email"
                    {...emailInputProps}
                    className="auth-input"
                    placeholder="you@company.com"
                    value={email}
                    onChange={(e) => { setEmail(e.target.value); setError(null); setSsoUrl(null); }}
                    required
                    autoComplete="email"
                    enterKeyHint="next"
                    aria-invalid={error ? true : undefined}
                  />
                </div>

                <div className="auth-field">
                  <div className="auth-label-row">
                    <label htmlFor="password" className="auth-label">Password</label>
                    <button type="button" className="auth-link-btn" onClick={() => { setError(null); setCaptchaToken(null); setIsForgotPassword(true); }}>
                      Forgot password?
                    </button>
                  </div>
                  <div className="auth-input-wrap">
                    <input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      className="auth-input auth-input--with-toggle"
                      placeholder="••••••••"
                      value={password}
                      onChange={(e) => { setPassword(e.target.value); setError(null); }}
                      required
                      autoComplete="current-password"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      enterKeyHint="go"
                      aria-invalid={error ? true : undefined}
                    />
                    <button
                      type="button"
                      className="auth-eye-btn"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                {loginCaptcha && <Turnstile action="login" onToken={setCaptchaToken} resetKey={captchaReset} />}

                {compact && <ErrorBanner error={error} id="login-error" />}

                {ssoUrl ? (
                  <a className="auth-btn" href={withNext(ssoUrl)}>
                    <KeyRound size={16} aria-hidden="true" />
                    <span>Continue with SSO</span>
                    <ArrowRight size={16} className="auth-btn__arrow" />
                  </a>
                ) : (
                <button
                  type="submit"
                  className="auth-btn"
                  disabled={isSubmitting}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 size={16} className="auth-spinner" />
                      <span>Signing in…</span>
                    </>
                  ) : (
                    <>
                      <span>Sign in to workspace</span>
                      <ArrowRight size={16} className="auth-btn__arrow" />
                    </>
                  )}
                </button>
                )}

                <div className="auth-divider" aria-hidden="true">or</div>
                <button
                  type="button"
                  className="auth-btn auth-btn--secondary"
                  onClick={() => window.location.assign(ssoHref())}
                >
                  <KeyRound size={16} aria-hidden="true" />
                  <span>Sign in with SSO</span>
                </button>
              </form>
            </div>

            <p className="auth-footer">
              Don&apos;t have an account? <Link href="/signup">Create account</Link>
            </p>
          </motion.div>
        ) : (
          <motion.div key="forgot" className="auth-shell" {...viewMotion}>
            <Link href="/" className="auth-brand">
              <span className="auth-logo-tile">
                <CorelyLogo size={32} />
              </span>
              <span className="auth-wordmark">Noviant</span>
            </Link>

            <div className="auth-heading">
              <h1 className="auth-title">Reset password</h1>
              <p className="auth-subtitle">
                {resetSent
                  ? "If an account uses this email, a reset link is on its way. It expires in 1 hour."
                  : "Enter your work email and we'll send you a reset link."}
              </p>
            </div>

            {resetSent ? (
              <div className="auth-card">
                <div className="auth-banner auth-banner--success" role="status">
                  <span className="auth-banner__icon" aria-hidden="true">
                    <CheckCircle size={14} />
                  </span>
                  <span className="auth-banner__text">Check <strong>{email}</strong> for the link. Don&apos;t see it? Look in spam.</span>
                </div>
                <button
                  type="button"
                  className="auth-btn auth-btn--back"
                  onClick={() => { setIsForgotPassword(false); setResetSent(false); setError(null); setCaptchaToken(null); }}
                >
                  <ArrowLeft size={16} className="auth-btn__arrow" />
                  <span>Back to sign in</span>
                </button>
              </div>
            ) : (
              <>
                <div className="auth-card">
                  {!compact && <ErrorBanner error={error} />}
                  <form className="auth-form" onSubmit={handleResetSubmit} onFocus={keepSubmitInView} noValidate>
                    <div className="auth-field">
                      <label htmlFor="reset-email" className="auth-label">Work Email</label>
                      <input
                        id="reset-email"
                        {...emailInputProps}
                        className="auth-input"
                        placeholder="you@company.com"
                        value={email}
                        onChange={(e) => { setEmail(e.target.value); setError(null); }}
                        required
                        autoComplete="email"
                        enterKeyHint="send"
                      />
                    </div>
                    <Turnstile action="forgot_password" onToken={setCaptchaToken} resetKey={captchaReset} />
                    {compact && <ErrorBanner error={error} />}
                    <button type="submit" className="auth-btn" disabled={isSubmitting}>
                      {isSubmitting ? (
                        <>
                          <Loader2 size={16} className="auth-spinner" />
                          <span>Sending…</span>
                        </>
                      ) : (
                        <>
                          <span>Send reset link</span>
                          <ArrowRight size={16} className="auth-btn__arrow" />
                        </>
                      )}
                    </button>
                  </form>
                </div>
                <p className="auth-footer">
                  Remember your password?{" "}
                  <button type="button" className="auth-footer-btn" onClick={() => { setIsForgotPassword(false); setError(null); setCaptchaToken(null); }}>Sign in</button>
                </p>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </AuthLayout>
  );
}
