"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Fingerprint,
  Globe,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  XCircle,
} from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { useAuth } from "@/app/lib/auth-context";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState, Switch } from "@/components/ui/feedback";
import { EmptyState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import { StatusBadge } from "@/components/ui/status-badge";
import { useConfirm } from "@/components/ui/confirm";
import { FieldError, formatDate, formatDateTime, MANAGE_SETTINGS, SettingsSectionHead, SettingsSkeleton } from "./shared";

type SsoType = "oidc" | "saml";

interface Connection {
  id: string;
  type: SsoType;
  name: string;
  enabled: boolean;
  enforce: boolean;
  jitProvisioning: boolean;
  defaultRoleId: string | null;
  issuer: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  samlEntityId: string | null;
  samlSsoUrl: string | null;
  hasSamlCertificate: boolean;
  urls: { oidcRedirectUri: string; samlEntityId: string; samlMetadataUrl: string; samlAcsUrl: string; startUrl: string };
}

interface Domain {
  id: string;
  domain: string;
  verifiedAt: string | null;
  txtName: string;
  txtValue: string;
}

interface ScimToken {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

interface Payload {
  connections: Connection[];
  domains: Domain[];
  scimTokens: ScimToken[];
  scimBaseUrl: string;
  roles: { id: string; name: string }[];
}

interface Check {
  label: string;
  ok: boolean;
  detail?: string;
}

/** A read-only value with a Copy button (URLs for the IdP admin, DNS records, tokens). */
function CopyField({ label, value, mono = true }: { label: string; value: string; mono?: boolean }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`Copied ${label.toLowerCase()}`);
    } catch {
      toast.error("Couldn't copy. Select the text and copy it by hand.");
    }
  };
  return (
    <div className="sso-copy">
      <span className="sso-copy__label">{label}</span>
      <div className="sso-copy__row">
        <code className={mono ? "sso-copy__value sso-mono" : "sso-copy__value"}>{value}</code>
        <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={copy} aria-label={`Copy ${label}`}>
          <Copy size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

const EMPTY_FORM = { name: "", issuer: "", clientId: "", clientSecret: "", samlSsoUrl: "", samlEntityId: "", samlCertificate: "" };

/**
 * Settings → Single sign-on (ENT-07): one OIDC or SAML connection, verified email domains, and
 * SCIM provisioning tokens. Admins (settings:manage) only.
 */
export default function SsoTab() {
  const { hasPermission, isLoading: authLoading } = useAuth();
  const canManage = hasPermission(MANAGE_SETTINGS);
  const confirm = useConfirm();

  const [data, setData] = useState<Payload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Connection editor
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorType, setEditorType] = useState<SsoType>("oidc");
  const [editing, setEditing] = useState<Connection | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);

  // Test results
  const [checks, setChecks] = useState<{ ok: boolean; checks: Check[]; testSignInUrl: string | null } | null>(null);
  const [testBanner, setTestBanner] = useState<{ ok: boolean; reason?: string; who?: string } | null>(null);

  const [newDomain, setNewDomain] = useState("");
  const [domainError, setDomainError] = useState<string | null>(null);

  const [tokenName, setTokenName] = useState("");
  const [tokenOpen, setTokenOpen] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setData(await apiFetch<Payload>("/api/settings/sso"));
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (canManage) load();
  }, [authLoading, canManage, load]);
  useRefreshHandler(() => (canManage ? load() : undefined));

  // Result of a "Test sign-in" round trip (/api/auth/sso/start?test=1 comes back here).
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const result = p.get("sso_test");
    if (!result) return;
    setTestBanner({ ok: result === "ok", reason: p.get("reason") ?? undefined, who: p.get("who") ?? undefined });
    window.history.replaceState(window.history.state, "", window.location.pathname);
  }, []);

  const connection = data?.connections[0] ?? null;

  const openEditor = (type: SsoType, c: Connection | null) => {
    setEditorType(type);
    setEditing(c);
    setFormError(null);
    setForm(
      c
        ? { name: c.name, issuer: c.issuer ?? "", clientId: c.clientId ?? "", clientSecret: "", samlSsoUrl: c.samlSsoUrl ?? "", samlEntityId: c.samlEntityId ?? "", samlCertificate: "" }
        : { ...EMPTY_FORM, name: type === "oidc" ? "Okta" : "SAML" }
    );
    setEditorOpen(true);
  };

  const saveConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const body: Record<string, unknown> = { name: form.name.trim() };
    if (editorType === "oidc") {
      if (form.issuer.trim()) body.issuer = form.issuer.trim();
      if (form.clientId.trim()) body.clientId = form.clientId.trim();
      if (form.clientSecret) body.clientSecret = form.clientSecret;
    } else {
      if (form.samlSsoUrl.trim()) body.samlSsoUrl = form.samlSsoUrl.trim();
      if (form.samlEntityId.trim()) body.samlEntityId = form.samlEntityId.trim();
      if (form.samlCertificate.trim()) body.samlCertificate = form.samlCertificate.trim();
    }
    setBusy("save");
    try {
      if (editing) await apiFetch(`/api/settings/sso/${editing.id}`, { method: "PATCH", json: body });
      else await apiFetch("/api/settings/sso", { method: "POST", json: { type: editorType, ...body } });
      setEditorOpen(false);
      setChecks(null);
      toast.success(editing ? "Saved the connection" : "Added the connection. Test it, then turn it on.");
      await load();
    } catch (err) {
      setFormError(errorMessage(err, "Couldn't save the connection."));
    } finally {
      setBusy(null);
    }
  };

  const patch = async (c: Connection, body: Record<string, unknown>, success: string) => {
    setBusy(`patch:${Object.keys(body)[0]}`);
    try {
      await apiFetch(`/api/settings/sso/${c.id}`, { method: "PATCH", json: body });
      toast.success(success);
      await load();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't change the connection."));
    } finally {
      setBusy(null);
    }
  };

  const toggleEnforce = async (c: Connection, next: boolean) => {
    if (next) {
      const ok = await confirm({
        title: "Require single sign-on?",
        description:
          "People with an email on your verified domains can no longer sign in with a password; they must use your identity provider. Admins with every permission keep password access as a break-glass account.",
        confirmLabel: "Require SSO",
      });
      if (!ok) return;
    }
    await patch(c, { enforce: next }, next ? "SSO is now required for your domains" : "Password sign-in is allowed again");
  };

  const runTest = async (c: Connection) => {
    setBusy("test");
    setChecks(null);
    try {
      setChecks(await apiFetch(`/api/settings/sso/${c.id}/test`, { method: "POST" }));
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't test the connection."));
    } finally {
      setBusy(null);
    }
  };

  const deleteConnection = async (c: Connection) => {
    const ok = await confirm({
      title: `Delete ${c.name}?`,
      description: "People go back to signing in with their password. Accounts created by SSO keep working through \"Forgot password\".",
      confirmLabel: "Delete connection",
      tone: "danger",
    });
    if (!ok) return;
    setBusy("delete");
    try {
      await apiFetch(`/api/settings/sso/${c.id}`, { method: "DELETE" });
      setChecks(null);
      toast.success("Deleted the SSO connection");
      await load();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't delete the connection."));
    } finally {
      setBusy(null);
    }
  };

  const addDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDomain.trim()) return setDomainError("Enter a domain like acme.com");
    setBusy("domain");
    setDomainError(null);
    try {
      await apiFetch("/api/settings/domains", { method: "POST", json: { domain: newDomain.trim() } });
      setNewDomain("");
      await load();
    } catch (err) {
      setDomainError(errorMessage(err, "Couldn't add the domain."));
    } finally {
      setBusy(null);
    }
  };

  const verifyDomain = async (d: Domain) => {
    setBusy(`verify:${d.id}`);
    try {
      const res = await apiFetch<{ verified: boolean; message?: string }>(`/api/settings/domains/${d.id}/verify`, { method: "POST" });
      if (res.verified) {
        toast.success(`${d.domain} is verified`);
        await load();
      } else {
        toast.error(res.message ?? "The TXT record wasn't found yet.");
      }
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't check DNS."));
    } finally {
      setBusy(null);
    }
  };

  const removeDomain = async (d: Domain) => {
    const ok = await confirm({
      title: `Remove ${d.domain}?`,
      description: "SSO stops recognising this domain, and SSO is no longer required for it.",
      confirmLabel: "Remove domain",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/settings/domains/${d.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't remove the domain."));
    }
  };

  const createToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenName.trim()) return;
    setBusy("token");
    try {
      const res = await apiFetch<{ token: string }>("/api/settings/scim-tokens", { method: "POST", json: { name: tokenName.trim() } });
      setNewToken(res.token);
      setTokenName("");
      await load();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't create the token."));
    } finally {
      setBusy(null);
    }
  };

  const revokeToken = async (t: ScimToken) => {
    const ok = await confirm({
      title: `Revoke "${t.name}"?`,
      description: "Your identity provider stops provisioning people with this token straight away.",
      confirmLabel: "Revoke token",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/settings/scim-tokens/${t.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't revoke the token."));
    }
  };

  const head = <SettingsSectionHead title="Single sign-on" description="Sign in with your identity provider, verified domains, and automatic provisioning (SCIM)." />;

  if (authLoading) return <SettingsSkeleton rows={3} />;
  if (!canManage) {
    return (
      <div className="settings-stack">
        {head}
        <div className="ui-card settings-card">
          <EmptyState compact icon={<Lock />} title="Only workspace admins can manage single sign-on" description="Ask an admin if you need SSO or SCIM set up." />
        </div>
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="settings-stack">
        {head}
        <ErrorState title="Couldn't load single sign-on settings" message={loadError} onRetry={load} />
      </div>
    );
  }
  if (!data) return <SettingsSkeleton rows={3} />;

  const verifiedCount = data.domains.filter((d) => d.verifiedAt).length;
  const roleOptions = data.roles.map((r) => ({ value: r.id, label: r.name }));

  // Setup overview: each step's state comes straight from the loaded settings.
  const steps: { n: number; title: string; status: string; done: boolean; href: string }[] = [
    {
      n: 1,
      title: "Verify your email domain",
      status: verifiedCount > 0 ? `${verifiedCount} verified` : data.domains.length > 0 ? "Waiting for DNS" : "Not started",
      done: verifiedCount > 0,
      href: "#sso-domains-heading",
    },
    {
      n: 2,
      title: "Connect your identity provider",
      status: connection ? (connection.enabled ? (connection.enforce ? "On · required" : "On") : "Set up · off") : "Not started",
      done: !!connection?.enabled,
      href: "#sso-connection-heading",
    },
    {
      n: 3,
      title: "Provision people with SCIM",
      status: data.scimTokens.length > 0 ? `${data.scimTokens.length} ${data.scimTokens.length === 1 ? "token" : "tokens"}` : "Optional",
      done: data.scimTokens.length > 0,
      href: "#sso-scim-heading",
    },
  ];

  return (
    <div className="settings-stack">
      {head}

      <ol className="ui-card settings-card sso-steps" aria-label="Setup steps">
        {steps.map((s) => (
          <li key={s.n} className={`sso-step${s.done ? " is-done" : ""}`}>
            <a href={s.href} className="sso-step__link">
              <span className="sso-step__n" aria-hidden="true">{s.done ? <CheckCircle2 size={16} /> : s.n}</span>
              <span className="sso-step__text">
                <span className="sso-step__title">{s.title}</span>
                <span className="sso-step__status">{s.status}</span>
              </span>
            </a>
          </li>
        ))}
      </ol>

      {testBanner && (
        <div className={`ui-card settings-card sso-banner ${testBanner.ok ? "sso-banner--ok" : "sso-banner--bad"}`} role="status">
          {testBanner.ok ? <CheckCircle2 size={18} aria-hidden="true" /> : <XCircle size={18} aria-hidden="true" />}
          <p>
            {testBanner.ok
              ? `Test sign-in worked${testBanner.who ? ` for ${testBanner.who}` : ""}. Nobody was signed in; turn the connection on when you're ready.`
              : `Test sign-in failed: ${testBanner.reason ?? "unknown error"}${testBanner.who ? ` (${testBanner.who})` : ""}`}
          </p>
          <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => setTestBanner(null)}>Dismiss</button>
        </div>
      )}

      {/* ── Connection ── */}
      <section className="ui-card settings-card" aria-labelledby="sso-connection-heading">
        <div className="ui-card-header">
          <div className="settings-card-heading">
            <h3 id="sso-connection-heading" className="type-heading">
              Identity provider{" "}
              {connection && (
                <StatusBadge tone={connection.enabled ? "success" : "neutral"}>{connection.enabled ? (connection.enforce ? "On · required" : "On") : "Off"}</StatusBadge>
              )}
            </h3>
            <p className="type-caption">
              {connection
                ? `${connection.name} · ${connection.type === "oidc" ? "OpenID Connect" : "SAML 2.0"}`
                : "Connect Okta, Microsoft Entra ID, Google Workspace or any OIDC / SAML 2.0 provider."}
            </p>
          </div>
          {connection && (
            <div className="sso-actions">
              <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => openEditor(connection.type, connection)}>
                <Pencil size={14} aria-hidden="true" /> Edit
              </button>
              <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm settings-danger-ghost" onClick={() => deleteConnection(connection)} disabled={busy !== null}>
                <Trash2 size={14} aria-hidden="true" /> Delete
              </button>
            </div>
          )}
        </div>

        {!connection ? (
          <div className="settings-card-body sso-choose">
            <button type="button" className="sso-choice press" onClick={() => openEditor("oidc", null)}>
              <span className="sso-choice__icon" aria-hidden="true"><Fingerprint size={18} /></span>
              <span className="sso-choice__title">OpenID Connect <span className="ui-badge ui-badge--accent">Recommended</span></span>
              <span className="sso-choice__desc">Recommended for Okta, Entra ID and Google Workspace. Needs an issuer URL, client ID and secret.</span>
            </button>
            <button type="button" className="sso-choice press" onClick={() => openEditor("saml", null)}>
              <span className="sso-choice__icon" aria-hidden="true"><KeyRound size={18} /></span>
              <span className="sso-choice__title">SAML 2.0</span>
              <span className="sso-choice__desc">For IdPs that only speak SAML. Needs the IdP SSO URL, entity ID and signing certificate.</span>
            </button>
          </div>
        ) : (
          <>
            <div className="settings-card-body sso-urls">
              <p className="settings-row-desc">Give these to your identity provider admin:</p>
              {connection.type === "oidc" ? (
                <CopyField label="Redirect (sign-in) URI" value={connection.urls.oidcRedirectUri} />
              ) : (
                <>
                  <CopyField label="ACS URL (Single sign-on URL / Reply URL)" value={connection.urls.samlAcsUrl} />
                  <CopyField label="SP entity ID (Audience)" value={connection.urls.samlEntityId} />
                  <CopyField label="SP metadata URL" value={connection.urls.samlMetadataUrl} />
                </>
              )}
              <CopyField label="Sign-in link (for an IdP app tile)" value={connection.urls.startUrl} />
            </div>

            <div className="settings-row">
              <div className="settings-row-left">
                <div>
                  <p className="settings-row-label">Test the connection</p>
                  <p className="settings-row-desc">Checks the settings, then lets you try a real sign-in without signing anyone in.</p>
                </div>
              </div>
              <div className="settings-row-control">
                <button type="button" className="ui-btn ui-btn--secondary" onClick={() => runTest(connection)} disabled={busy !== null}>
                  <RefreshCw size={16} aria-hidden="true" className={busy === "test" ? "sso-spin" : undefined} /> {busy === "test" ? "Testing…" : "Test"}
                </button>
              </div>
            </div>
            {checks && (
              <div className="settings-card-body sso-checks">
                <ul>
                  {checks.checks.map((c) => (
                    <li key={c.label} className={c.ok ? "sso-check--ok" : "sso-check--bad"}>
                      {c.ok ? <CheckCircle2 size={16} aria-hidden="true" /> : <XCircle size={16} aria-hidden="true" />}
                      <span>
                        {c.label}
                        {c.detail ? <span className="type-caption"> · {c.detail}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
                {checks.testSignInUrl && (
                  <a className="ui-btn ui-btn--primary" href={checks.testSignInUrl}>
                    <ExternalLink size={16} aria-hidden="true" /> Try a test sign-in
                  </a>
                )}
              </div>
            )}

            <div className="settings-row">
              <div className="settings-row-left">
                <div>
                  <p className="settings-row-label" id="sso-enabled">Turn on SSO</p>
                  <p className="settings-row-desc">Shows &quot;Sign in with SSO&quot; for your verified domains. Password sign-in keeps working unless you require SSO.</p>
                </div>
              </div>
              <div className="settings-row-control">
                <Switch checked={connection.enabled} disabled={busy !== null} label="Turn on SSO" onCheckedChange={(v) => patch(connection, { enabled: v }, v ? "SSO is on" : "SSO is off")} />
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-left">
                <div>
                  <p className="settings-row-label">Require SSO</p>
                  <p className="settings-row-desc">
                    {verifiedCount === 0
                      ? "Verify a domain below first."
                      : "Block password sign-in for people on your verified domains. Admins with every permission keep password access as a break-glass account."}
                  </p>
                </div>
              </div>
              <div className="settings-row-control">
                <Switch
                  checked={connection.enforce}
                  disabled={busy !== null || !connection.enabled || verifiedCount === 0}
                  label="Require SSO"
                  onCheckedChange={(v) => toggleEnforce(connection, v)}
                />
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-left">
                <div>
                  <p className="settings-row-label">Create accounts on first sign-in</p>
                  <p className="settings-row-desc">Just-in-time provisioning: people on your verified domains who sign in with SSO join with the default role.</p>
                </div>
              </div>
              <div className="settings-row-control">
                <Switch
                  checked={connection.jitProvisioning}
                  disabled={busy !== null}
                  label="Create accounts on first sign-in"
                  onCheckedChange={(v) => patch(connection, { jitProvisioning: v }, v ? "New people are added on first sign-in" : "Only invited people can sign in with SSO")}
                />
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-left">
                <div>
                  <p className="settings-row-label">Default role</p>
                  <p className="settings-row-desc">For people added by SSO or SCIM. When unset, they get Viewer.</p>
                </div>
              </div>
              <div className="settings-row-control">
                <Select
                  size="sm"
                  aria-label="Default role"
                  value={connection.defaultRoleId ?? ""}
                  placeholder="Viewer"
                  options={roleOptions}
                  onChange={(v) => patch(connection, { defaultRoleId: v || null }, "Default role saved")}
                  disabled={busy !== null}
                />
              </div>
            </div>
          </>
        )}
      </section>

      {/* ── Domains ── */}
      <section className="ui-card settings-card" aria-labelledby="sso-domains-heading">
        <div className="ui-card-header">
          <div className="settings-card-heading">
            <h3 id="sso-domains-heading" className="type-heading">Verified domains</h3>
            <p className="type-caption">Prove you own your email domain with a DNS TXT record. SSO only signs in people on verified domains.</p>
          </div>
        </div>
        {data.domains.map((d) => (
          <div key={d.id} className="settings-row sso-domain">
            <div className="settings-row-left">
              <div className="settings-row-icon" aria-hidden="true"><Globe size={16} /></div>
              <div className="sso-domain__text">
                <p className="settings-row-label">
                  {d.domain} <StatusBadge tone={d.verifiedAt ? "success" : "warning"}>{d.verifiedAt ? "Verified" : "Waiting for DNS"}</StatusBadge>
                </p>
                {d.verifiedAt ? (
                  <p className="settings-row-desc">Verified {formatDate(d.verifiedAt)}.</p>
                ) : (
                  <div className="sso-dns">
                    <p className="settings-row-desc">Add this TXT record at your DNS provider, then press Verify. Changes can take up to an hour.</p>
                    <CopyField label="Host / name" value={`${d.txtName} (or @)`} />
                    <CopyField label="TXT value" value={d.txtValue} />
                  </div>
                )}
              </div>
            </div>
            <div className="settings-row-control sso-actions">
              {!d.verifiedAt && (
                <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => verifyDomain(d)} disabled={busy !== null}>
                  {busy === `verify:${d.id}` ? "Checking…" : "Verify"}
                </button>
              )}
              <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm settings-danger-ghost" onClick={() => removeDomain(d)} aria-label={`Remove ${d.domain}`}>
                <Trash2 size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        ))}
        <form className="settings-card-body sso-inline-form" onSubmit={addDomain} noValidate>
          <input
            className="ui-input"
            placeholder="acme.com"
            aria-label="Domain"
            value={newDomain}
            onChange={(e) => { setNewDomain(e.target.value); setDomainError(null); }}
            aria-invalid={domainError ? true : undefined}
            aria-describedby={domainError ? "sso-domain-error" : undefined}
            autoCapitalize="none"
            spellCheck={false}
          />
          <button type="submit" className="ui-btn ui-btn--secondary" disabled={busy !== null}>
            <Plus size={16} aria-hidden="true" /> Add domain
          </button>
        </form>
        {domainError && (
          <div className="settings-card-body settings-card-body--tight">
            <FieldError id="sso-domain-error" message={domainError} />
          </div>
        )}
      </section>

      {/* ── SCIM ── */}
      <section className="ui-card settings-card" aria-labelledby="sso-scim-heading">
        <div className="ui-card-header">
          <div className="settings-card-heading">
            <h3 id="sso-scim-heading" className="type-heading">SCIM provisioning</h3>
            <p className="type-caption">
              Let your identity provider add, update and deactivate members and sync groups to teams. Deactivating someone in the IdP signs them out here.
            </p>
          </div>
          <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => { setNewToken(null); setTokenOpen(true); }}>
            <Plus size={14} aria-hidden="true" /> New token
          </button>
        </div>
        <div className="settings-card-body sso-urls">
          <CopyField label="SCIM base URL" value={data.scimBaseUrl} />
        </div>
        {data.scimTokens.length === 0 ? (
          <div className="settings-card-body settings-card-body--tight">
            <p className="settings-row-desc">No tokens yet. Create one and paste it into your IdP&apos;s provisioning settings as the bearer token.</p>
          </div>
        ) : (
          data.scimTokens.map((t) => (
            <div key={t.id} className="settings-row">
              <div className="settings-row-left">
                <div className="settings-row-icon" aria-hidden="true"><KeyRound size={16} /></div>
                <div>
                  <p className="settings-row-label">{t.name}</p>
                  <p className="settings-row-desc">
                    Created {formatDate(t.createdAt)} · {t.lastUsedAt ? `last used ${formatDateTime(t.lastUsedAt)}` : "never used"}
                  </p>
                </div>
              </div>
              <div className="settings-row-control">
                <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm settings-danger-ghost" onClick={() => revokeToken(t)}>
                  Revoke<span className="sr-only"> {t.name}</span>
                </button>
              </div>
            </div>
          ))
        )}
      </section>

      <p className="type-caption sso-footnote">
        Requiring two-factor authentication for password sign-in is under <Link href="/dashboard/settings/security">Security</Link>.
      </p>

      {/* ── Connection editor ── */}
      <Dialog
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        dismissible={busy !== "save"}
        title={editing ? `Edit ${editing.name}` : editorType === "oidc" ? "Add an OpenID Connect provider" : "Add a SAML 2.0 provider"}
        description={
          editorType === "oidc"
            ? "Create a web app (OIDC, authorization code) in your IdP with the redirect URI shown after saving, then paste its details here."
            : "Create a SAML app in your IdP with the ACS URL and entity ID shown after saving, then paste the IdP's details here."
        }
        footer={
          <>
            <button type="button" className="ui-btn ui-btn--secondary" onClick={() => setEditorOpen(false)} disabled={busy === "save"}>Cancel</button>
            <button type="submit" form="sso-editor" className="ui-btn ui-btn--primary" disabled={busy === "save"}>{busy === "save" ? "Saving…" : "Save"}</button>
          </>
        }
      >
        <form id="sso-editor" className="settings-form" onSubmit={saveConnection} noValidate>
          <div className="settings-field">
            <label htmlFor="sso-name" className="settings-row-label">Name</label>
            <input id="sso-name" className="ui-input" value={form.name} maxLength={100} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Okta" />
          </div>
          {editorType === "oidc" ? (
            <>
              <div className="settings-field">
                <label htmlFor="sso-issuer" className="settings-row-label">Issuer URL</label>
                <input id="sso-issuer" className="ui-input" value={form.issuer} onChange={(e) => setForm({ ...form, issuer: e.target.value })} placeholder="https://acme.okta.com" autoCapitalize="none" spellCheck={false} />
                <p className="type-caption">Okta: https://your-org.okta.com · Entra ID: https://login.microsoftonline.com/&lt;tenant-id&gt;/v2.0 · Google: https://accounts.google.com</p>
              </div>
              <div className="settings-field">
                <label htmlFor="sso-client-id" className="settings-row-label">Client ID</label>
                <input id="sso-client-id" className="ui-input" value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} autoCapitalize="none" spellCheck={false} />
              </div>
              <div className="settings-field">
                <label htmlFor="sso-client-secret" className="settings-row-label">Client secret</label>
                <input
                  id="sso-client-secret"
                  type="password"
                  className="ui-input"
                  value={form.clientSecret}
                  onChange={(e) => setForm({ ...form, clientSecret: e.target.value })}
                  placeholder={editing?.hasClientSecret ? "Saved. Type to replace it." : ""}
                  autoComplete="off"
                />
                <p className="type-caption">Stored encrypted. Never shown again.</p>
              </div>
            </>
          ) : (
            <>
              <div className="settings-field">
                <label htmlFor="sso-saml-url" className="settings-row-label">IdP single sign-on URL</label>
                <input id="sso-saml-url" className="ui-input" value={form.samlSsoUrl} onChange={(e) => setForm({ ...form, samlSsoUrl: e.target.value })} placeholder="https://acme.okta.com/app/…/sso/saml" autoCapitalize="none" spellCheck={false} />
              </div>
              <div className="settings-field">
                <label htmlFor="sso-saml-entity" className="settings-row-label">IdP entity ID (Issuer)</label>
                <input id="sso-saml-entity" className="ui-input" value={form.samlEntityId} onChange={(e) => setForm({ ...form, samlEntityId: e.target.value })} placeholder="http://www.okta.com/exk…" autoCapitalize="none" spellCheck={false} />
              </div>
              <div className="settings-field">
                <label htmlFor="sso-saml-cert" className="settings-row-label">IdP signing certificate</label>
                <textarea
                  id="sso-saml-cert"
                  className="ui-input sso-mono"
                  rows={5}
                  value={form.samlCertificate}
                  onChange={(e) => setForm({ ...form, samlCertificate: e.target.value })}
                  placeholder={editing?.hasSamlCertificate ? "Saved. Paste a new one to replace it." : "-----BEGIN CERTIFICATE-----"}
                  spellCheck={false}
                />
              </div>
            </>
          )}
          <FieldError id="sso-editor-error" message={formError} />
        </form>
      </Dialog>

      {/* ── SCIM token ── */}
      <Dialog
        open={tokenOpen}
        onClose={() => { setTokenOpen(false); setNewToken(null); }}
        size="sm"
        title={newToken ? "Copy your SCIM token" : "New SCIM token"}
        description={newToken ? "Paste it into your identity provider now. It won't be shown again." : "Name it after the identity provider that will use it."}
      >
        {newToken ? (
          <div className="settings-form">
            <CopyField label="Bearer token" value={newToken} />
            <CopyField label="SCIM base URL" value={data.scimBaseUrl} />
            <button type="button" className="ui-btn ui-btn--primary" onClick={() => { setTokenOpen(false); setNewToken(null); }}>Done</button>
          </div>
        ) : (
          <form className="settings-form" onSubmit={createToken} noValidate>
            <div className="settings-field">
              <label htmlFor="scim-token-name" className="settings-row-label">Name</label>
              <input id="scim-token-name" className="ui-input" value={tokenName} maxLength={100} onChange={(e) => setTokenName(e.target.value)} placeholder="Okta" />
            </div>
            <button type="submit" className="ui-btn ui-btn--primary" disabled={busy !== null || !tokenName.trim()}>
              {busy === "token" ? "Creating…" : "Create token"}
            </button>
          </form>
        )}
      </Dialog>

      <style>{`
        .sso-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; }
        .sso-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
        .sso-choose { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
        .sso-choice { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; padding: 16px; text-align: left; border-radius: 12px; border: 1px solid var(--hairline); background: var(--surface); color: var(--text-primary); cursor: pointer; font: inherit; transition: border-color 150ms ease-out, box-shadow 200ms ease-out; }
        .sso-choice:hover { border-color: var(--accent-border); box-shadow: 0 0 0 3px var(--accent-wash); }
        .sso-choice:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
        .sso-choice__icon { display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; margin-bottom: 4px; border-radius: 9px; background: var(--accent-soft); border: 1px solid var(--accent-border); color: var(--accent-text); }
        .sso-choice__title { display: inline-flex; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; }
        .sso-steps { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
        .sso-step + .sso-step { border-left: 1px solid var(--hairline); }
        .sso-step__link { display: flex; align-items: flex-start; gap: 12px; padding: 14px 16px; color: inherit; text-decoration: none; height: 100%; transition: background-color 150ms ease-out; }
        .sso-step__link:hover { background: var(--surface-hover); }
        .sso-step__link:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
        .sso-step__n { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; flex-shrink: 0; border-radius: 9999px; border: 1px solid var(--hairline); background: var(--surface-secondary); font-size: 12px; font-weight: 600; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
        .sso-step.is-done .sso-step__n { border-color: transparent; background: var(--success-soft); color: var(--success); }
        .sso-step__text { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
        .sso-step__title { font-size: 13.5px; line-height: 20px; font-weight: 600; color: var(--text-primary); }
        .sso-step__status { font-size: 12.5px; line-height: 18px; color: var(--text-tertiary); }
        .sso-step.is-done .sso-step__status { color: var(--success); }
        @media (max-width: 1024px) {
          .sso-steps { grid-template-columns: minmax(0, 1fr); }
          .sso-step + .sso-step { border-left: 0; border-top: 1px solid var(--hairline); }
          .sso-step__link { min-height: 56px; }
        }
        .sso-choice__desc { font-size: 13px; color: var(--text-secondary); line-height: 18px; }
        .sso-urls { display: flex; flex-direction: column; gap: 10px; }
        .sso-copy { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
        .sso-copy__label { font-size: 12px; font-weight: 600; color: var(--text-secondary); }
        .sso-copy__row { display: flex; align-items: center; gap: 4px; min-width: 0; }
        .sso-copy__value { flex: 1; min-width: 0; padding: 6px 10px; border-radius: 8px; background: var(--surface-hover); overflow-wrap: anywhere; font-size: 12.5px; line-height: 18px; user-select: all; }
        .sso-checks ul { list-style: none; margin: 0 0 12px; padding: 0; display: flex; flex-direction: column; gap: 6px; }
        .sso-checks li { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; line-height: 18px; }
        .sso-check--ok svg { color: var(--success); flex-shrink: 0; margin-top: 1px; }
        .sso-check--bad svg { color: var(--error); flex-shrink: 0; margin-top: 1px; }
        .sso-banner { display: flex; align-items: center; gap: 10px; padding: 12px 16px; }
        .sso-banner p { flex: 1; margin: 0; font-size: 13px; line-height: 18px; }
        .sso-banner--ok svg { color: var(--success); }
        .sso-banner--bad svg { color: var(--error); }
        .sso-domain .settings-row-left { min-width: 0; flex: 1; }
        .sso-domain__text { min-width: 0; flex: 1; }
        .sso-dns { display: flex; flex-direction: column; gap: 8px; margin-top: 6px; }
        .sso-inline-form { display: flex; gap: 8px; flex-wrap: wrap; }
        .sso-inline-form .ui-input { flex: 1 1 200px; min-width: 0; }
        .sso-footnote { padding: 0 4px; }
        .sso-spin { animation: sso-spin 1s linear infinite; }
        @keyframes sso-spin { to { transform: rotate(360deg); } }
      `}</style>
    </div>
  );
}
