"use client";

import { useState, Suspense } from "react";
import { Loader2, ArrowLeft, ArrowRight, AlertCircle, CheckCircle, Eye, EyeOff } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import CorelyLogo from "@/components/icons/corely-logo";
import { useIsCompact } from "@/lib/mobile";
import { advanceOnEnter, keepSubmitInView } from "../login/phone-form";
import { AuthLayout } from "../login/auth-layout";
import "../login/login.css";

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const token = searchParams.get("token");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const compact = useIsCompact();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    if (password.length < 8) {
      setError("Use a password with at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("The two passwords don't match. Type the same password in both fields.");
      return;
    }

    setIsSubmitting(true);
    setError("");

    try {
      await apiFetch("/api/auth/reset-password", { method: "POST", json: { token, newPassword: password } });
      setSuccess(true);
      setTimeout(() => {
        router.push("/login");
      }, 4000);
    } catch (err: unknown) {
      const msg = errorMessage(err, "We couldn't reset your password. Try again.");
      setError(
        /invalid or expired/i.test(msg)
          ? "This reset link is invalid or has expired. Request a new one from the sign-in page."
          : msg
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const errorBanner = error ? (
    <div className="auth-banner auth-banner--error" role="alert">
      <span className="auth-banner__icon" aria-hidden="true">
        <AlertCircle size={14} />
      </span>
      <span className="auth-banner__text">{error}</span>
    </div>
  ) : null;

  // Shared by both password fields; the show / hide button reveals both.
  const passwordProps = {
    type: showPassword ? "text" : "password",
    placeholder: "••••••••",
    required: true,
    minLength: 8,
    autoComplete: "new-password",
    autoCapitalize: "none",
    autoCorrect: "off",
    spellCheck: false,
  } as const;

  return (
    <div className="auth-shell">
      <Link href="/" className="auth-brand">
        <span className="auth-logo-tile">
          <CorelyLogo size={32} />
        </span>
        <span className="auth-wordmark">Noviant</span>
      </Link>

      <div className="auth-heading">
        <h1 className="auth-title">Choose a new password</h1>
        <p className="auth-subtitle">
          {success
            ? "Your password is updated."
            : token
              ? "Use at least 8 characters."
              : "This page needs the link from your reset email."}
        </p>
      </div>

      {success && (
        <div className="auth-card">
          <div className="auth-banner auth-banner--success" role="status">
            <span className="auth-banner__icon" aria-hidden="true">
              <CheckCircle size={14} />
            </span>
            <span className="auth-banner__text">Password reset. Taking you to sign in…</span>
          </div>
          <Link href="/login" className="auth-btn">
            <span>Sign in now</span>
            <ArrowRight size={16} className="auth-btn__arrow" />
          </Link>
        </div>
      )}

      {!success && !token && (
        <div className="auth-card">
          <div className="auth-banner auth-banner--error" role="alert">
            <span className="auth-banner__icon" aria-hidden="true">
              <AlertCircle size={14} />
            </span>
            <span className="auth-banner__text">
              The reset link is missing or incomplete. Open the link from your email again, or request a new one.
            </span>
          </div>
          <Link href="/login" className="auth-btn">
            <span>Request a new link</span>
            <ArrowRight size={16} className="auth-btn__arrow" />
          </Link>
        </div>
      )}

      {!success && token && (
        <div className="auth-card">
          <form className="auth-form" onSubmit={handleSubmit} onFocus={keepSubmitInView} onKeyDown={advanceOnEnter} noValidate>
            {/* On phones the error sits just above the submit button instead */}
            {!compact && errorBanner}
            <div className="auth-field">
              <label htmlFor="password" className="auth-label">New password</label>
              <div className="auth-input-wrap">
                <input
                  id="password"
                  {...passwordProps}
                  className="auth-input auth-input--with-toggle"
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); setError(""); }}
                  enterKeyHint="next"
                />
                <button
                  type="button"
                  className="auth-eye-btn"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? "Hide passwords" : "Show passwords"}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
            <div className="auth-field">
              <label htmlFor="confirmPassword" className="auth-label">Confirm new password</label>
              <input
                id="confirmPassword"
                {...passwordProps}
                className="auth-input"
                value={confirmPassword}
                onChange={(e) => { setConfirmPassword(e.target.value); setError(""); }}
                enterKeyHint="go"
              />
            </div>

            {compact && errorBanner}

            <button
              type="submit"
              className="auth-btn"
              disabled={isSubmitting}
            >
              {isSubmitting ? (
                <>
                  <Loader2 size={16} className="auth-spinner" />
                  <span>Resetting…</span>
                </>
              ) : (
                <>
                  <span>Reset password</span>
                  <ArrowRight size={16} className="auth-btn__arrow" />
                </>
              )}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <AuthLayout
      back={
        <Link href="/" className="auth-back-link">
          <ArrowLeft size={16} /> Back to Home
        </Link>
      }
    >      <Suspense
        fallback={
          <div className="auth-shell">
            <div className="auth-card auth-card--loading">
              <Loader2 size={20} className="auth-spinner" />
            </div>
          </div>
        }
      >
        <ResetPasswordForm />
      </Suspense>
    </AuthLayout>
  );
}
