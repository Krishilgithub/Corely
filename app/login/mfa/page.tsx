"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowLeft, ArrowRight, Check, Copy, Loader2, ShieldCheck } from "lucide-react";
import CorelyLogo from "@/components/icons/corely-logo";
import { apiFetch, ApiError, errorMessage } from "@/lib/client-api";
import { safeNextPath } from "@/lib/safe-next";
import "../login.css";

type Step =
  | { kind: "loading" }
  | { kind: "verify" }
  | { kind: "enroll-intro" }
  | { kind: "enroll-scan"; qr: string; secret: string }
  | { kind: "codes"; codes: string[]; next: string };

/**
 * The second step of a password sign-in (/login/mfa). The session here is an "MFA pending" one
 * (lib/session.ts): it can only call the MFA routes.
 * - verify: enter the 6-digit code, or a recovery code.
 * - enroll: the workspace requires two-factor and this person hasn't set it up: scan, confirm,
 *   save the recovery codes, then continue.
 */
export default function MfaPage() {
  const [step, setStep] = useState<Step>({ kind: "loading" });
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [copied, setCopied] = useState(false);

  const nextPath = () => safeNextPath(new URLSearchParams(window.location.search).get("next")) ?? "/dashboard";

  useEffect(() => {
    apiFetch<{ pending: "verify" | "enroll" | null; email: string }>("/api/auth/mfa")
      .then((d) => {
        setEmail(d.email);
        if (d.pending === "verify") setStep({ kind: "verify" });
        else if (d.pending === "enroll") setStep({ kind: "enroll-intro" });
        else window.location.replace(nextPath()); // already fully signed in
      })
      .catch(() => window.location.replace(`/login?next=${encodeURIComponent(nextPath())}`));
  }, []);

  const fail = (err: unknown, fallback: string) => {
    if (err instanceof ApiError && err.status === 401) {
      setError("This sign-in expired. Sign in again.");
      setTimeout(() => window.location.replace("/login"), 1500);
      return;
    }
    setError(errorMessage(err, fallback));
  };

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = code.trim();
    if (!value) return setError(useRecovery ? "Enter one of your recovery codes." : "Enter the 6-digit code from your app.");
    setBusy(true);
    setError(null);
    try {
      const d = await apiFetch<{ next: string }>("/api/auth/mfa/verify", {
        method: "POST",
        json: useRecovery ? { recoveryCode: value, next: nextPath() } : { code: value, next: nextPath() },
      });
      window.location.assign(d.next);
    } catch (err) {
      fail(err, "That code didn't work.");
      setBusy(false);
    }
  };

  const startEnroll = async () => {
    setBusy(true);
    setError(null);
    try {
      const d = await apiFetch<{ qr: string; secret: string }>("/api/auth/mfa/setup", { method: "POST" });
      setStep({ kind: "enroll-scan", qr: d.qr, secret: d.secret });
      setCode("");
    } catch (err) {
      fail(err, "Couldn't start the set-up.");
    } finally {
      setBusy(false);
    }
  };

  const confirmEnroll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.replace(/\s/g, ""))) return setError("Enter the 6-digit code from your app.");
    setBusy(true);
    setError(null);
    try {
      const d = await apiFetch<{ recoveryCodes: string[]; next: string | null }>("/api/auth/mfa/enable", {
        method: "POST",
        json: { code: code.replace(/\s/g, ""), next: nextPath() },
      });
      setStep({ kind: "codes", codes: d.recoveryCodes, next: d.next ?? nextPath() });
    } catch (err) {
      fail(err, "That code didn't work.");
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    window.location.replace("/login");
  };

  const copyCodes = async (codes: string[]) => {
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const banner = error && (
    <div className="auth-banner auth-banner--error" role="alert" id="mfa-error">
      <span className="auth-banner__icon" aria-hidden="true"><AlertCircle size={14} /></span>
      <span className="auth-banner__text">{error}</span>
    </div>
  );

  const title =
    step.kind === "verify" ? "Two-factor authentication" : step.kind === "codes" ? "Save your recovery codes" : step.kind === "loading" ? "Checking your sign-in…" : "Set up two-factor authentication";
  const subtitle =
    step.kind === "verify"
      ? `Enter the code from your authenticator app${email ? ` for ${email}` : ""}.`
      : step.kind === "enroll-intro"
        ? "Your workspace requires two-factor authentication. Set it up once with an authenticator app (1Password, Google Authenticator, Microsoft Authenticator…)."
        : step.kind === "enroll-scan"
          ? "Scan the QR code with your authenticator app, then enter the 6-digit code it shows."
          : step.kind === "codes"
            ? "Each code signs you in once if you lose your phone. They won't be shown again."
            : "";

  return (
    <div className="auth-page">
      <div className="auth-glow" aria-hidden="true" />
      {step.kind !== "codes" && (
        <button type="button" onClick={cancel} className="auth-back-link" style={{ border: "none", background: "transparent", cursor: "pointer" }}>
          <ArrowLeft size={16} /> Cancel sign-in
        </button>
      )}
      <div className="auth-shell">
        <Link href="/" className="auth-brand">
          <span className="auth-logo-tile">
            <CorelyLogo size={32} />
          </span>
          <span className="auth-wordmark">Corely</span>
        </Link>
        <div className="auth-heading">
          <h1 className="auth-title">{title}</h1>
          {subtitle && <p className="auth-subtitle">{subtitle}</p>}
        </div>

        {step.kind === "loading" && (
          <div className="auth-card auth-card--loading" aria-busy="true">
            <Loader2 size={20} className="auth-spinner" />
          </div>
        )}

        {step.kind === "verify" && (
          <div className="auth-card">
            {banner}
            <form className="auth-form" onSubmit={verify} noValidate aria-describedby={error ? "mfa-error" : undefined}>
              <div className="auth-field">
                <label htmlFor="mfa-code" className="auth-label">{useRecovery ? "Recovery code" : "6-digit code"}</label>
                <input
                  id="mfa-code"
                  className={useRecovery ? "auth-input" : "auth-input auth-input--code"}
                  value={code}
                  onChange={(e) => { setCode(e.target.value); setError(null); }}
                  inputMode={useRecovery ? "text" : "numeric"}
                  autoComplete="one-time-code"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={useRecovery ? 20 : 7}
                  placeholder={useRecovery ? "abcde-12345" : "123456"}
                  autoFocus
                  enterKeyHint="go"
                />
              </div>
              <button type="submit" className="auth-btn" disabled={busy}>
                {busy ? <Loader2 size={16} className="auth-spinner" /> : <ShieldCheck size={16} aria-hidden="true" />}
                <span>{busy ? "Checking…" : "Verify and sign in"}</span>
              </button>
            </form>
            <button type="button" className="auth-link-btn" onClick={() => { setUseRecovery((v) => !v); setCode(""); setError(null); }}>
              {useRecovery ? "Use a code from your app instead" : "Lost your phone? Use a recovery code"}
            </button>
          </div>
        )}

        {step.kind === "enroll-intro" && (
          <div className="auth-card">
            {banner}
            <button type="button" className="auth-btn" onClick={startEnroll} disabled={busy}>
              {busy ? <Loader2 size={16} className="auth-spinner" /> : <ShieldCheck size={16} aria-hidden="true" />}
              <span>Set up two-factor authentication</span>
            </button>
          </div>
        )}

        {step.kind === "enroll-scan" && (
          <div className="auth-card">
            {banner}
            <div className="auth-qr">
              {/* eslint-disable-next-line @next/next/no-img-element -- a data: URL QR code */}
              <img src={step.qr} alt="QR code for your authenticator app" />
              <p className="auth-note">Can&apos;t scan? Enter this key in the app instead:</p>
              <code className="auth-secret">{step.secret}</code>
            </div>
            <form className="auth-form" onSubmit={confirmEnroll} noValidate>
              <div className="auth-field">
                <label htmlFor="mfa-enroll-code" className="auth-label">6-digit code</label>
                <input
                  id="mfa-enroll-code"
                  className="auth-input auth-input--code"
                  value={code}
                  onChange={(e) => { setCode(e.target.value); setError(null); }}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={7}
                  placeholder="123456"
                  enterKeyHint="go"
                />
              </div>
              <button type="submit" className="auth-btn" disabled={busy}>
                {busy ? <Loader2 size={16} className="auth-spinner" /> : <Check size={16} aria-hidden="true" />}
                <span>{busy ? "Checking…" : "Turn on two-factor"}</span>
              </button>
            </form>
          </div>
        )}

        {step.kind === "codes" && (
          <div className="auth-card">
            <ul className="auth-codes" aria-label="Recovery codes">
              {step.codes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <button type="button" className="auth-btn auth-btn--secondary" onClick={() => copyCodes(step.codes)}>
              {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
              <span>{copied ? "Copied" : "Copy codes"}</span>
            </button>
            <button type="button" className="auth-btn" onClick={() => window.location.assign(step.next)}>
              <span>I saved them, continue</span>
              <ArrowRight size={16} className="auth-btn__arrow" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
