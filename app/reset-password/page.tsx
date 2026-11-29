"use client";

import { useState, Suspense } from "react";
import { Loader2, ArrowLeft, ArrowRight, AlertCircle, CheckCircle } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import CorelyLogo from "@/components/icons/corely-logo";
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

  return (
    <div className="auth-shell">
      <Link href="/" className="auth-brand">
        <span className="auth-logo-tile">
          <CorelyLogo size={32} />
        </span>
        <span className="auth-wordmark">Corely</span>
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
          <form className="auth-form" onSubmit={handleSubmit} noValidate>
            {error && (
              <div className="auth-banner auth-banner--error" role="alert">
                <span className="auth-banner__icon" aria-hidden="true">
                  <AlertCircle size={14} />
                </span>
                <span className="auth-banner__text">{error}</span>
              </div>
            )}
            <div className="auth-field">
              <label htmlFor="password" className="auth-label">New password</label>
              <input
                id="password"
                type="password"
                className="auth-input"
                placeholder="••••••••"
                value={password}
                onChange={(e) => { setPassword(e.target.value); setError(""); }}
                required
                minLength={8}
                autoComplete="new-password"
              />
            </div>
            <div className="auth-field">
              <label htmlFor="confirmPassword" className="auth-label">Confirm new password</label>
              <input
                id="confirmPassword"
                type="password"
                className="auth-input"
                placeholder="••••••••"
                value={confirmPassword}
                onChange={(e) => { setConfirmPassword(e.target.value); setError(""); }}
                required
                minLength={8}
                autoComplete="new-password"
              />
            </div>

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
    <div className="auth-page">
      <div className="auth-glow" aria-hidden="true" />
      <Link href="/" className="auth-back-link">
        <ArrowLeft size={16} /> Back to Home
      </Link>
      <Suspense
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
    </div>
  );
}
