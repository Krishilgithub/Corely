"use client";

import { useState, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useAuth } from "../lib/auth-context";
import { errorMessage } from "@/lib/client-api";
import { Loader2, ArrowLeft, ArrowRight, Eye, EyeOff, AlertCircle, CheckCircle2 } from "lucide-react";
import Link from "next/link";
import CorelyLogo from "@/components/icons/corely-logo";
import { useIsCompact } from "@/lib/mobile";
import { advanceOnEnter, emailInputProps, keepSubmitInView } from "../login/phone-form";
import { Turnstile, useCaptchaSiteKey } from "../login/turnstile";
import { AuthLayout } from "../login/auth-layout";
import "../login/login.css";

// Colours are status tokens, so the meter works in light and dark mode.
function getPasswordStrength(password: string): { score: number; label: string; color: string } {
  if (!password) return { score: 0, label: "", color: "var(--hairline)" };
  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/[A-Z]/.test(password)) score++;
  if (/[0-9]/.test(password)) score++;
  if (/[^A-Za-z0-9]/.test(password)) score++;

  if (score <= 1) return { score: 1, label: "Weak", color: "var(--error)" };
  if (score <= 2) return { score: 2, label: "Fair", color: "var(--warning)" };
  if (score <= 3) return { score: 3, label: "Good", color: "var(--success)" };
  return { score: 4, label: "Strong", color: "var(--success)" };
}

/**
 * Sign-up with the human check (only used when CAPTCHA is configured; otherwise useAuth().register).
 * The session cookie is set by the response, so a full page load opens the new workspace.
 */
async function registerWithCaptcha(input: { name: string; company: string; email: string; password: string; captchaToken: string }): Promise<void> {
  let res: Response;
  try {
    res = await fetch("/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  } catch {
    throw new Error("Couldn't reach Noviant. Check your connection and try again.");
  }
  if (res.ok) {
    window.location.assign("/dashboard");
    return;
  }
  const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
  if (body?.code === "captcha_required") throw new Error(body.error || "Confirm you're human, then try again.");
  if (res.status === 409) throw new Error("An account with this email already exists. Sign in instead, or reset your password.");
  if (res.status === 400) throw new Error("Check the form: every field is required and the password needs at least 8 characters.");
  if (res.status === 429) throw new Error(body?.error || "Too many sign-ups from this network. Try again in an hour.");
  throw new Error("We couldn't create your workspace right now. Try again in a moment.");
}

export default function SignupPage() {
  const [name, setName] = useState("");
  const [company, setCompany] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [tosAccepted, setTosAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { register } = useAuth();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const captchaOn = useCaptchaSiteKey() !== null;
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);

  const compact = useIsCompact();

  const strength = useMemo(() => getPasswordStrength(password), [password]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !company.trim() || !email.trim() || !password) {
      setError("Fill in your name, company, work email and a password.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError("Enter a valid work email, like jane@acme.com.");
      return;
    }
    if (password.length < 8) { setError("Use a password with at least 8 characters."); return; }
    if (!tosAccepted) { setError("Accept the Terms of Service and Privacy Policy to continue."); return; }
    if (captchaOn && !captchaToken) { setError("Confirm you're human, then create your workspace."); return; }

    setError(null);
    setIsSubmitting(true);
    try {
      if (captchaOn && captchaToken) {
        await registerWithCaptcha({ name: name.trim(), company: company.trim(), email: email.trim(), password, captchaToken });
      } else {
        await register(name.trim(), company.trim(), email, password);
      }
    } catch (err) {
      setError(errorMessage(err, "We couldn't create your workspace. Try again."));
      if (captchaOn) setCaptchaReset((n) => n + 1); // tokens are single use
    } finally {
      setIsSubmitting(false);
    }
  };

  const errorBanner = (
    <AnimatePresence>
      {error && (
        <motion.div
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="auth-banner auth-banner--error"
          role="alert"
          id="signup-error"
        >
          <span className="auth-banner__icon" aria-hidden="true">
            <AlertCircle size={14} />
          </span>
          <span className="auth-banner__text">{error}</span>
        </motion.div>
      )}
    </AnimatePresence>
  );

  return (
    <AuthLayout
      back={
        <Link href="/" className="auth-back-link">
          <ArrowLeft size={16} /> Back to Home
        </Link>
      }
    >
      <div className="auth-shell">
        <Link href="/" className="auth-brand">
          <span className="auth-logo-tile">
            <CorelyLogo size={32} />
          </span>
          <span className="auth-wordmark">Noviant</span>
        </Link>

        <div className="auth-heading">
          <h1 className="auth-title">Create your workspace</h1>
          <p className="auth-subtitle">Connect your tools and get answers with sources, in one place.</p>
        </div>

        <div className="auth-card">
          {/* Error Banner (on phones it sits just above the submit button) */}
          {!compact && errorBanner}

          <form className="auth-form" onSubmit={handleSubmit} onFocus={keepSubmitInView} onKeyDown={advanceOnEnter} noValidate aria-describedby={error ? "signup-error" : undefined}>
            {/* Name + Company side by side */}
            <div className="auth-grid-2">
              <div className="auth-field">
                <label htmlFor="name" className="auth-label">Full Name</label>
                <input id="name" type="text" className="auth-input" placeholder="Jane Doe" value={name} onChange={(e) => { setName(e.target.value); setError(null); }} required autoComplete="name" autoCapitalize="words" enterKeyHint="next" />
              </div>
              <div className="auth-field">
                <label htmlFor="company" className="auth-label">Company</label>
                <input id="company" type="text" className="auth-input" placeholder="Acme Corp" value={company} onChange={(e) => { setCompany(e.target.value); setError(null); }} required autoComplete="organization" autoCapitalize="words" enterKeyHint="next" />
              </div>
            </div>

            <div className="auth-field">
              <label htmlFor="email" className="auth-label">Work Email</label>
              <input id="email" {...emailInputProps} className="auth-input" placeholder="jane@acme.com" value={email} onChange={(e) => { setEmail(e.target.value); setError(null); }} required autoComplete="email" enterKeyHint="next" />
            </div>

            <div className="auth-field">
              <label htmlFor="password" className="auth-label">Password</label>
              <div className="auth-input-wrap">
                <input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  className="auth-input auth-input--with-toggle"
                  placeholder="Min. 8 characters"
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); setError(null); }}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="done"
                />
                <button type="button" className="auth-eye-btn" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? "Hide password" : "Show password"}>
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>

              {/* Password strength bar */}
              {password.length > 0 && (
                <div className="auth-strength" aria-live="polite">
                  <div className="auth-strength__bars">
                    {[1, 2, 3, 4].map((level) => (
                      <div
                        key={level}
                        className="auth-strength__bar"
                        style={level <= strength.score ? { background: strength.color } : undefined}
                      />
                    ))}
                  </div>
                  <div className="auth-strength__meta">
                    {strength.score >= 3 && <CheckCircle2 size={12} style={{ color: strength.color }} />}
                    <span className="auth-strength__label" style={{ color: strength.color }}>{strength.label}</span>
                    {strength.score < 3 && <span className="auth-strength__hint">— use uppercase, numbers, symbols</span>}
                  </div>
                </div>
              )}
            </div>

            {/* ToS Checkbox */}
            <label className="auth-check auth-check--top">
              <input
                type="checkbox"
                checked={tosAccepted}
                onChange={(e) => { setTosAccepted(e.target.checked); setError(null); }}
                className="auth-checkbox"
              />
              <span>
                I agree to Noviant&apos;s{" "}
                <Link href="/terms" className="auth-inline-link">Terms of Service</Link>
                {" "}and{" "}
                <Link href="/privacy" className="auth-inline-link">Privacy Policy</Link>
              </span>
            </label>

            <Turnstile action="signup" onToken={setCaptchaToken} resetKey={captchaReset} />

            {compact && errorBanner}

            <button
              type="submit"
              className="auth-btn"
              disabled={isSubmitting}
            >
              {isSubmitting ? (
                <>
                  <Loader2 size={16} className="auth-spinner" />
                  <span>Creating workspace…</span>
                </>
              ) : (
                <>
                  <span>Create workspace</span>
                  <ArrowRight size={16} className="auth-btn__arrow" />
                </>
              )}
            </button>
          </form>
        </div>

        <p className="auth-footer">
          Already have an account? <Link href="/login">Sign in</Link>
        </p>
      </div>
    </AuthLayout>
  );
}
