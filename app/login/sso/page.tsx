"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowLeft, ArrowRight, KeyRound, Loader2 } from "lucide-react";
import CorelyLogo from "@/components/icons/corely-logo";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { emailInputProps } from "../phone-form";
import { AuthLayout } from "../auth-layout";
import "../login.css";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Messages for /login/sso?error=<code> (codes from lib/sso/complete.ts). */
const ERRORS: Record<string, string> = {
  not_found: "We couldn't find single sign-on for that address. Check the email, or sign in with your password.",
  disabled: "Single sign-on is turned off for this workspace. Ask your admin, or sign in with your password.",
  idp_error: "Your identity provider didn't complete the sign-in. Try again, or ask your IT admin.",
  invalid_response: "The sign-in from your identity provider couldn't be verified. Try again, or ask your IT admin to check the SSO settings.",
  state: "That sign-in link expired or was already used. Start again.",
  config: "Single sign-on isn't set up correctly for this workspace. Ask your Noviant admin to check Settings → Single sign-on.",
  domain_not_verified: "Your email's domain isn't verified for this workspace yet. Ask your Noviant admin to verify it.",
  not_member: "You're not a member of this workspace yet. Ask your Noviant admin to invite you.",
  deactivated: "Your account has been deactivated. Ask a workspace admin to restore it.",
  plan_limit: "This workspace has no free seats. Ask your Noviant admin to add seats.",
};

/** "Sign in with SSO": finds the workspace's identity provider from the work email and goes there. */
export default function SsoLoginPage() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [next, setNext] = useState<string | null>(null);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get("email")) setEmail(p.get("email")!);
    if (p.get("next")) setNext(p.get("next"));
    const code = p.get("error");
    if (code) setError(ERRORS[code] ?? "Single sign-on didn't work. Try again.");
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!EMAIL_RE.test(email.trim())) {
      setError("Enter your work email, like you@company.com.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const data = await apiFetch<{ sso: boolean; startUrl?: string }>("/api/auth/sso/lookup", { method: "POST", json: { email: email.trim() } });
      if (!data.sso || !data.startUrl) {
        setError("Your company hasn't set up single sign-on with Noviant. Sign in with your password instead.");
        setBusy(false);
        return;
      }
      window.location.assign(next ? `${data.startUrl}&next=${encodeURIComponent(next)}` : data.startUrl);
    } catch (err) {
      setError(errorMessage(err, "Couldn't look up single sign-on. Try again."));
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      back={
        <Link href="/login" className="auth-back-link">
          <ArrowLeft size={16} /> Back to sign in
        </Link>
      }
    >      <div className="auth-shell">
        <Link href="/" className="auth-brand">
          <span className="auth-logo-tile">
            <CorelyLogo size={32} />
          </span>
          <span className="auth-wordmark">Noviant</span>
        </Link>
        <div className="auth-heading">
          <h1 className="auth-title">Sign in with SSO</h1>
          <p className="auth-subtitle">Use your company&apos;s identity provider (Okta, Microsoft Entra ID, Google Workspace…)</p>
        </div>
        <div className="auth-card">
          {error && (
            <div className="auth-banner auth-banner--error" role="alert" id="sso-error">
              <span className="auth-banner__icon" aria-hidden="true"><AlertCircle size={14} /></span>
              <span className="auth-banner__text">{error}</span>
            </div>
          )}
          <form className="auth-form" onSubmit={submit} noValidate aria-describedby={error ? "sso-error" : undefined}>
            <div className="auth-field">
              <label htmlFor="sso-email" className="auth-label">Work Email</label>
              <input
                id="sso-email"
                {...emailInputProps}
                className="auth-input"
                placeholder="you@company.com"
                value={email}
                onChange={(e) => { setEmail(e.target.value); setError(null); }}
                autoComplete="email"
                enterKeyHint="go"
              />
            </div>
            <button type="submit" className="auth-btn" disabled={busy}>
              {busy ? (
                <>
                  <Loader2 size={16} className="auth-spinner" />
                  <span>Finding your company…</span>
                </>
              ) : (
                <>
                  <KeyRound size={16} aria-hidden="true" />
                  <span>Continue with SSO</span>
                  <ArrowRight size={16} className="auth-btn__arrow" />
                </>
              )}
            </button>
          </form>
        </div>
        <p className="auth-footer">
          Not using SSO? <Link href="/login">Sign in with your password</Link>
        </p>
      </div>
    </AuthLayout>
  );
}
