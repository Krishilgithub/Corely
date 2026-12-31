"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Link2, Loader2, Mail, Trash2 } from "lucide-react";
import { useConfirm } from "@/components/ui/confirm";
import { ErrorState } from "@/components/ui/feedback";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { providerDisplayName } from "../sources/components/catalog";

/** One row of GET /api/identities. */
interface Identity {
  id: string;
  provider: string;
  kind: "verified_email" | "account";
  label: string;
  email: string | null;
  createdAt: string;
}

/** Names not in the Sources catalog: verified emails. Tools and accounts come from the catalog. */
const PROVIDER_NAMES: Record<string, string> = {
  email: "Verified email",
};

function providerName(provider: string) {
  return (
    PROVIDER_NAMES[provider] ??
    providerDisplayName(provider) ??
    provider.charAt(0).toUpperCase() + provider.slice(1).replace(/_/g, " ")
  );
}

/**
 * "Connected accounts" on the Profile page (CON-02). Documents a tool shares only with
 * specific people are matched to Noviant users by email and by these accounts: the tool
 * accounts linked when the person connected a source, and work emails they verified here.
 */
export function ConnectedAccounts() {
  const confirm = useConfirm();
  const [identities, setIdentities] = useState<Identity[] | null>(null);
  const [primaryEmail, setPrimaryEmail] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  // Adding an email: step 1 sends a code, step 2 checks it.
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState("");
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await apiFetch<{ primaryEmail: string; identities: Identity[] }>("/api/identities");
      setIdentities(data?.identities ?? []);
      setPrimaryEmail(data?.primaryEmail ?? "");
    } catch (err) {
      setLoadError(errorMessage(err, "Couldn't load your connected accounts."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const resetForm = () => {
    setAdding(false);
    setEmail("");
    setCode("");
    setCodeSentTo(null);
    setFormError(null);
  };

  const sendCode = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const target = (codeSentTo ?? email).trim();
    if (!target) {
      setFormError("Enter the email you use in your tools.");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await apiFetch("/api/identities/email", { method: "POST", json: { email: target } });
      setCodeSentTo(target);
      setCode("");
      toast.success(`Code sent to ${target}`, { description: "It expires in 10 minutes." });
    } catch (err) {
      setFormError(errorMessage(err, "Couldn't send the code."));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!codeSentTo) return;
    setBusy(true);
    setFormError(null);
    try {
      const data = await apiFetch<{ identity: Identity }>("/api/identities/email/verify", {
        method: "POST",
        json: { email: codeSentTo, code: code.trim() },
      });
      if (data?.identity) setIdentities((prev) => [...(prev ?? []), data.identity]);
      toast.success(`${codeSentTo} verified`, { description: "Documents shared with it in your tools can now be found in Noviant." });
      resetForm();
    } catch (err) {
      setFormError(errorMessage(err, "That code didn't work."));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (identity: Identity) => {
    const isEmail = identity.kind === "verified_email";
    const ok = await confirm({
      title: isEmail ? `Remove ${identity.label}?` : `Unlink your ${providerName(identity.provider)} account?`,
      description: isEmail
        ? "Documents shared only with this email stop showing up for you in Ask Noviant and search. You can verify it again later."
        : `Documents shared only with this ${providerName(identity.provider)} account stop showing up for you. Reconnecting ${providerName(identity.provider)} in Sources links it again.`,
      confirmLabel: isEmail ? "Remove email" : "Unlink account",
      tone: "danger",
    });
    if (!ok) return;
    setRemovingId(identity.id);
    try {
      await apiFetch(`/api/identities/${identity.id}`, { method: "DELETE" });
      setIdentities((prev) => (prev ?? []).filter((i) => i.id !== identity.id));
      toast.success(isEmail ? "Email removed" : "Account unlinked");
    } catch (err) {
      toast.error("Couldn't remove it", { description: errorMessage(err) });
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <section className="ui-card settings-card" aria-labelledby="connected-accounts-title">
      <div className="ui-card-header">
        <div className="settings-card-heading">
          <h2 id="connected-accounts-title" className="type-heading">Connected accounts</h2>
          <p className="type-caption">
            When a tool shares a document only with specific people (a private Drive file, a private Slack channel), Noviant
            shows it to you if it is shared with your sign-in email{primaryEmail ? ` (${primaryEmail})` : ""}, your email&apos;s
            domain, or one of these accounts.
          </p>
        </div>
      </div>

      {loadError ? (
        <div className="settings-card-body">
          <ErrorState compact title="Couldn't load connected accounts" message={loadError} onRetry={() => void load()} />
        </div>
      ) : identities === null ? (
        <div className="settings-card-body" aria-busy="true">
          <span className="sr-only">Loading connected accounts…</span>
          <div className="ui-skeleton" style={{ height: 56, borderRadius: 12 }} />
        </div>
      ) : (
        <>
          {identities.length === 0 && (
            <div className="settings-row">
              <div className="settings-row-left">
                <span className="settings-row-icon" aria-hidden="true"><Link2 size={16} /></span>
                <div>
                  <p className="settings-row-label">No connected accounts yet</p>
                  <p className="settings-row-desc">
                    Connecting a tool in Sources links your account in it. If you use a different work email in a tool, add it below.
                  </p>
                </div>
              </div>
            </div>
          )}
          {identities.map((identity) => {
            const isEmail = identity.kind === "verified_email";
            const removing = removingId === identity.id;
            return (
              <div key={identity.id} className="settings-row">
                <div className="settings-row-left">
                  <span className="settings-row-icon" aria-hidden="true">
                    {isEmail ? <Mail size={16} /> : <Link2 size={16} />}
                  </span>
                  <div>
                    <p className="settings-row-label" style={{ overflowWrap: "anywhere" }}>{identity.label}</p>
                    <p className="settings-row-desc">
                      {isEmail ? "Verified email" : `${providerName(identity.provider)} account`} · added{" "}
                      {new Date(identity.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                </div>
                <div className="settings-row-control">
                  <button
                    type="button"
                    className="ui-btn ui-btn--ghost ui-btn--sm"
                    onClick={() => void remove(identity)}
                    disabled={removing}
                    aria-label={isEmail ? `Remove ${identity.label}` : `Unlink ${providerName(identity.provider)} account ${identity.label}`}
                  >
                    {removing ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Trash2 size={16} aria-hidden="true" />}
                    {isEmail ? "Remove" : "Unlink"}
                  </button>
                </div>
              </div>
            );
          })}

          {adding ? (
            <form className="settings-row" onSubmit={codeSentTo ? verify : sendCode} noValidate>
              <div className="settings-row-left">
                <span className="settings-row-icon" aria-hidden="true"><Mail size={16} /></span>
                <div>
                  <label htmlFor={codeSentTo ? "identity-code" : "identity-email"} className="settings-row-label">
                    {codeSentTo ? `Code sent to ${codeSentTo}` : "Another work email"}
                  </label>
                  <p className="settings-row-desc">
                    {codeSentTo
                      ? "Enter the 6-digit code from the email. Nothing is added until you do."
                      : "We email a code to prove it's yours. Only verified emails are used to match documents."}
                  </p>
                </div>
              </div>
              <div className="settings-row-control settings-row-control--field">
                {codeSentTo ? (
                  <input
                    id="identity-code"
                    className="ui-input settings-control-input"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder="123456"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                    aria-invalid={formError ? true : undefined}
                    aria-describedby={formError ? "identity-form-error" : undefined}
                    disabled={busy}
                  />
                ) : (
                  <input
                    id="identity-email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    className="ui-input settings-control-input"
                    placeholder="you@company.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    aria-invalid={formError ? true : undefined}
                    aria-describedby={formError ? "identity-form-error" : undefined}
                    disabled={busy}
                  />
                )}
                {formError && (
                  <p id="identity-form-error" className="settings-field-error" role="alert">
                    {formError}
                  </p>
                )}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="submit"
                    className="ui-btn ui-btn--primary ui-btn--sm"
                    disabled={busy || (codeSentTo ? code.length !== 6 : !email.trim())}
                    aria-busy={busy}
                  >
                    {busy ? "Working…" : codeSentTo ? "Verify" : "Send code"}
                  </button>
                  {codeSentTo && (
                    <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => void sendCode()} disabled={busy}>
                      Resend code
                    </button>
                  )}
                  <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={resetForm} disabled={busy}>
                    Cancel
                  </button>
                </div>
              </div>
            </form>
          ) : (
            <div className="settings-card-footer settings-card-footer--start">
              <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => setAdding(true)}>
                <Mail size={16} aria-hidden="true" /> Add a work email
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
