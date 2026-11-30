"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Check, Copy, KeyRound, ShieldCheck, ShieldOff, Smartphone } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/feedback";
import { StatusBadge } from "@/components/ui/status-badge";

interface MfaStatus {
  enabled: boolean;
  enabledAt: string | null;
  recoveryCodesLeft: number;
  requiredByWorkspace: boolean;
  workspaceName: string | null;
}

type DialogState =
  | null
  | { kind: "setup"; qr: string; secret: string }
  | { kind: "codes"; codes: string[] }
  | { kind: "regenerate" }
  | { kind: "disable" };

/**
 * Profile → Security: two-factor authentication with an authenticator app (TOTP).
 * Turn on (scan, confirm, save 10 recovery codes), make new recovery codes, turn off (password +
 * code). Its own file so the profile page stays shared with the Connected accounts section.
 */
export default function MfaSection() {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setStatus(await apiFetch<MfaStatus>("/api/auth/mfa"));
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const open = (d: DialogState) => {
    setCode("");
    setPassword("");
    setFieldError(null);
    setCopied(false);
    setDialog(d);
  };

  const startSetup = async () => {
    setBusy(true);
    try {
      const d = await apiFetch<{ qr: string; secret: string }>("/api/auth/mfa/setup", { method: "POST" });
      open({ kind: "setup", qr: d.qr, secret: d.secret });
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't start the set-up. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const confirmSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.replace(/\s/g, ""))) return setFieldError("Enter the 6-digit code from your app.");
    setBusy(true);
    try {
      const d = await apiFetch<{ recoveryCodes: string[] }>("/api/auth/mfa/enable", { method: "POST", json: { code: code.replace(/\s/g, "") } });
      open({ kind: "codes", codes: d.recoveryCodes });
      toast.success("Two-factor authentication is on. Your other devices were signed out.");
      load();
    } catch (err) {
      setFieldError(errorMessage(err, "That code didn't work."));
    } finally {
      setBusy(false);
    }
  };

  const regenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.replace(/\s/g, ""))) return setFieldError("Enter the 6-digit code from your app.");
    setBusy(true);
    try {
      const d = await apiFetch<{ recoveryCodes: string[] }>("/api/auth/mfa/recovery-codes", { method: "POST", json: { code: code.replace(/\s/g, "") } });
      open({ kind: "codes", codes: d.recoveryCodes });
      load();
    } catch (err) {
      setFieldError(errorMessage(err, "That code didn't work."));
    } finally {
      setBusy(false);
    }
  };

  const disable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return setFieldError("Enter a code from your app or a recovery code.");
    setBusy(true);
    try {
      await apiFetch("/api/auth/mfa/disable", { method: "POST", json: { password, code: code.trim() } });
      setDialog(null);
      toast.success("Two-factor authentication is off");
      load();
    } catch (err) {
      setFieldError(errorMessage(err, "Couldn't turn it off."));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (codes: string[]) => {
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      setCopied(true);
    } catch {
      toast.error("Couldn't copy. Select the codes and copy them by hand.");
    }
  };

  if (loadError) return <ErrorState title="Couldn't load two-factor settings" message={loadError} onRetry={load} />;
  if (!status) return <div className="ui-skeleton" style={{ height: 120, borderRadius: 12 }} aria-busy="true" />;

  const codeInput = (id: string, label: string, numeric = true) => (
    <div className="mfa-field">
      <label htmlFor={id} className="settings-row-label">{label}</label>
      <input
        id={id}
        className="ui-input mfa-code-input"
        value={code}
        onChange={(e) => { setCode(e.target.value); setFieldError(null); }}
        inputMode={numeric ? "numeric" : "text"}
        autoComplete="one-time-code"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={numeric ? 7 : 20}
        placeholder={numeric ? "123456" : "123456 or abcde-12345"}
        aria-invalid={fieldError ? true : undefined}
        aria-describedby={fieldError ? `${id}-error` : undefined}
      />
      {fieldError && <p id={`${id}-error`} className="settings-field-error" role="alert">{fieldError}</p>}
    </div>
  );

  return (
    <section className="ui-card settings-card" aria-labelledby="mfa-heading">
      <div className="ui-card-header">
        <div className="settings-card-heading">
          <h2 id="mfa-heading" className="type-heading">
            Two-factor authentication{" "}
            {status.enabled ? <StatusBadge tone="success">On</StatusBadge> : <StatusBadge tone="neutral">Off</StatusBadge>}
          </h2>
          <p className="type-caption">
            {status.enabled
              ? `Signing in with your password also asks for a code from your authenticator app. ${status.recoveryCodesLeft} recovery code${status.recoveryCodesLeft === 1 ? "" : "s"} left.`
              : "Ask for a code from an authenticator app (1Password, Google Authenticator, Microsoft Authenticator…) when you sign in with your password."}
          </p>
        </div>
      </div>
      {status.requiredByWorkspace && (
        <div className="settings-card-body settings-card-body--tight">
          <p className="settings-row-desc">
            {status.workspaceName ?? "Your workspace"} requires two-factor authentication{status.enabled ? ", so it can't be turned off." : "."}
          </p>
        </div>
      )}
      <div className="settings-card-footer settings-card-footer--start">
        {status.enabled ? (
          <>
            <button type="button" className="ui-btn ui-btn--secondary" onClick={() => open({ kind: "regenerate" })}>
              <KeyRound size={16} aria-hidden="true" /> New recovery codes
            </button>
            {!status.requiredByWorkspace && (
              <button type="button" className="ui-btn ui-btn--ghost settings-danger-ghost" onClick={() => open({ kind: "disable" })}>
                <ShieldOff size={16} aria-hidden="true" /> Turn off
              </button>
            )}
          </>
        ) : (
          <button type="button" className="ui-btn ui-btn--primary" onClick={startSetup} disabled={busy}>
            <Smartphone size={16} aria-hidden="true" /> {busy ? "Starting…" : "Turn on two-factor"}
          </button>
        )}
      </div>

      <Dialog
        open={dialog?.kind === "setup"}
        onClose={() => setDialog(null)}
        dismissible={!busy}
        size="sm"
        title="Set up your authenticator app"
        description="Scan the QR code, then enter the 6-digit code the app shows."
      >
        {dialog?.kind === "setup" && (
          <form onSubmit={confirmSetup} className="mfa-dialog" noValidate>
            <div className="mfa-qr">
              {/* eslint-disable-next-line @next/next/no-img-element -- a data: URL QR code */}
              <img src={dialog.qr} alt="QR code for your authenticator app" width={180} height={180} />
              <p className="type-caption">Can&apos;t scan? Enter this key:</p>
              <code className="mfa-secret">{dialog.secret}</code>
            </div>
            {codeInput("mfa-setup-code", "6-digit code")}
            <div className="mfa-actions">
              <button type="button" className="ui-btn ui-btn--ghost" onClick={() => setDialog(null)} disabled={busy}>Cancel</button>
              <button type="submit" className="ui-btn ui-btn--primary" disabled={busy}>
                <ShieldCheck size={16} aria-hidden="true" /> {busy ? "Checking…" : "Turn on"}
              </button>
            </div>
          </form>
        )}
      </Dialog>

      <Dialog
        open={dialog?.kind === "codes"}
        onClose={() => setDialog(null)}
        size="sm"
        title="Save your recovery codes"
        description="Each code signs you in once if you lose your phone. Store them somewhere safe; they won't be shown again."
      >
        {dialog?.kind === "codes" && (
          <div className="mfa-dialog">
            <ul className="mfa-codes" aria-label="Recovery codes">
              {dialog.codes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <div className="mfa-actions">
              <button type="button" className="ui-btn ui-btn--secondary" onClick={() => copy(dialog.codes)}>
                {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />} {copied ? "Copied" : "Copy"}
              </button>
              <button type="button" className="ui-btn ui-btn--primary" onClick={() => setDialog(null)}>I saved them</button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={dialog?.kind === "regenerate"}
        onClose={() => setDialog(null)}
        dismissible={!busy}
        size="sm"
        title="New recovery codes"
        description="Your old recovery codes stop working."
      >
        <form onSubmit={regenerate} className="mfa-dialog" noValidate>
          {codeInput("mfa-regen-code", "Code from your authenticator app")}
          <div className="mfa-actions">
            <button type="button" className="ui-btn ui-btn--ghost" onClick={() => setDialog(null)} disabled={busy}>Cancel</button>
            <button type="submit" className="ui-btn ui-btn--primary" disabled={busy}>{busy ? "Checking…" : "Make new codes"}</button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={dialog?.kind === "disable"}
        onClose={() => setDialog(null)}
        dismissible={!busy}
        size="sm"
        title="Turn off two-factor authentication?"
        description="Confirm it's you with your password and a code."
      >
        <form onSubmit={disable} className="mfa-dialog" noValidate>
          <div className="mfa-field">
            <label htmlFor="mfa-disable-password" className="settings-row-label">Current password</label>
            <input
              id="mfa-disable-password"
              type="password"
              className="ui-input"
              autoComplete="current-password"
              value={password}
              onChange={(e) => { setPassword(e.target.value); setFieldError(null); }}
            />
          </div>
          {codeInput("mfa-disable-code", "Code from your app, or a recovery code", false)}
          <div className="mfa-actions">
            <button type="button" className="ui-btn ui-btn--ghost" onClick={() => setDialog(null)} disabled={busy}>Cancel</button>
            <button type="submit" className="ui-btn ui-btn--danger-solid" disabled={busy}>{busy ? "Turning off…" : "Turn off"}</button>
          </div>
        </form>
      </Dialog>

      <style>{`
        .mfa-dialog { display: flex; flex-direction: column; gap: 16px; }
        .mfa-field { display: flex; flex-direction: column; gap: 6px; }
        .mfa-code-input { font-variant-numeric: tabular-nums; letter-spacing: 0.15em; }
        .mfa-qr { display: flex; flex-direction: column; align-items: center; gap: 8px; text-align: center; }
        .mfa-qr img { width: 180px; height: 180px; border-radius: 12px; background: #fff; padding: 8px; border: 1px solid var(--hairline); }
        .mfa-secret { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; word-break: break-all; padding: 6px 10px; border-radius: 8px; background: var(--surface-hover); user-select: all; }
        .mfa-codes { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 0; padding: 0; list-style: none; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 14px; }
        .mfa-codes li { padding: 6px 8px; border-radius: 8px; background: var(--surface-hover); text-align: center; }
        .mfa-actions { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
      `}</style>
    </section>
  );
}
