"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { BookOpen, CheckCircle2, Copy, Info, Key, Lock, Plus, Trash2 } from "lucide-react";
import { apiFetch, ApiError, errorMessage } from "@/lib/client-api";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/feedback";
import { EmptyState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import { useConfirm } from "@/components/ui/confirm";
import { useAuth } from "@/app/lib/auth-context";
import { useRefreshHandler } from "@/lib/mobile";
import { formatDate, FieldError, SettingsSectionHead, SettingsSkeleton } from "./shared";

const MANAGE_API_KEYS = "apikeys:manage";

type Scope = "ask" | "search" | "documents:read" | "sources:read";

/** Keep in sync with API_KEY_SCOPES in lib/api-auth.ts (that file imports the database client). */
const SCOPES: { value: Scope; label: string; hint: string }[] = [
  { value: "ask", label: "Ask", hint: "POST /api/v1/ask: answers with citations" },
  { value: "search", label: "Search", hint: "POST /api/v1/search: matching passages" },
  { value: "documents:read", label: "Read documents", hint: "GET /api/v1/documents: titles, links, dates (no content)" },
  { value: "sources:read", label: "Read sources", hint: "GET /api/v1/sources: connected tools" },
];

const EXPIRY_OPTIONS = [
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
  { value: "never", label: "Never" },
];

interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  scopes: Scope[];
  status: "active" | "expired" | "revoked" | "legacy";
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

const STATUS_BADGE: Record<ApiKey["status"], { tone: string; label: string }> = {
  active: { tone: "success", label: "Active" },
  expired: { tone: "warning", label: "Expired" },
  revoked: { tone: "neutral", label: "Revoked" },
  legacy: { tone: "neutral", label: "Old key (can't be used)" },
};

function CreateKeyDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (key: ApiKey) => void }) {
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<Scope[]>(["ask", "search"]);
  const [expiry, setExpiry] = useState("90");
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rawKey, setRawKey] = useState<string | null>(null);

  const errors = {
    name: submitted && !name.trim() ? "Give the key a name, e.g. the tool that will use it." : null,
    scopes: submitted && scopes.length === 0 ? "Pick at least one scope." : null,
  };

  const reset = () => {
    setName("");
    setScopes(["ask", "search"]);
    setExpiry("90");
    setSubmitted(false);
    setRawKey(null);
    onClose();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!name.trim() || scopes.length === 0) return;
    setSaving(true);
    try {
      const data = await apiFetch<{ apiKey: ApiKey; rawKey: string }>("/api/settings/api-keys", {
        method: "POST",
        json: { name: name.trim(), scopes, expiresInDays: expiry === "never" ? null : Number(expiry) },
      });
      setRawKey(data.rawKey);
      onCreated(data.apiKey);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't create the key. Try again."));
    } finally {
      setSaving(false);
    }
  };

  const toggle = (s: Scope) => setScopes((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));

  return (
    <Dialog
      open={open}
      onClose={rawKey ? reset : () => !saving && reset()}
      dismissible={!saving && !rawKey}
      title={rawKey ? "Copy your API key" : "Create API key"}
      description={rawKey ? undefined : "The key can read sources shared with everyone in this workspace. It never sees private sources or restricted documents."}
      footer={
        rawKey ? (
          <button type="button" className="ui-btn ui-btn--primary" onClick={reset}>
            I&apos;ve copied it
          </button>
        ) : (
          <>
            <button type="button" className="ui-btn ui-btn--secondary" onClick={reset} disabled={saving}>
              Cancel
            </button>
            <button type="submit" form="settings-apikey-form" className="ui-btn ui-btn--primary" disabled={saving}>
              {saving ? "Creating…" : "Create key"}
            </button>
          </>
        )
      }
    >
      {rawKey ? (
        <div className="settings-invite-done">
          <span className="ui-icon-well ui-icon-well--success"><CheckCircle2 /></span>
          <div className="settings-password-row">
            <code className="settings-key-chip settings-password" style={{ wordBreak: "break-all" }}>{rawKey}</code>
            <button
              type="button"
              className="ui-icon-btn ui-icon-btn--sm"
              aria-label="Copy API key"
              onClick={() => {
                navigator.clipboard
                  .writeText(rawKey)
                  .then(() => toast.success("Copied the API key"))
                  .catch(() => toast.error("Couldn't copy. Select the key and copy it yourself."));
              }}
            >
              <Copy size={16} aria-hidden="true" />
            </button>
          </div>
          <p className="settings-readonly-note">
            <Info size={14} aria-hidden="true" />
            <span>This is the only time the key is shown. Noviant stores only a hash of it. Keep it in a secret manager, never in code.</span>
          </p>
        </div>
      ) : (
        <form id="settings-apikey-form" className="settings-form" onSubmit={submit} noValidate>
          <div className="settings-field">
            <label htmlFor="settings-apikey-name" className="settings-row-label">Name</label>
            <input
              id="settings-apikey-name"
              type="text"
              className="ui-input"
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Support bot"
              autoComplete="off"
              aria-invalid={errors.name ? true : undefined}
              aria-describedby={errors.name ? "settings-apikey-name-error" : undefined}
            />
            <FieldError id="settings-apikey-name-error" message={errors.name} />
          </div>
          <fieldset className="settings-field" aria-describedby={errors.scopes ? "settings-apikey-scopes-error" : undefined}>
            <legend className="settings-row-label">Scopes</legend>
            {SCOPES.map((s) => (
              <label key={s.value} style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "6px 0", cursor: "pointer" }}>
                <input type="checkbox" checked={scopes.includes(s.value)} onChange={() => toggle(s.value)} style={{ marginTop: 3 }} />
                <span>
                  <span className="settings-row-label">{s.label}</span>
                  <span className="settings-row-desc" style={{ display: "block" }}>{s.hint}</span>
                </span>
              </label>
            ))}
            <FieldError id="settings-apikey-scopes-error" message={errors.scopes} />
          </fieldset>
          <div className="settings-field">
            <span className="settings-row-label" id="settings-apikey-expiry">Expires after</span>
            <Select aria-label="Expires after" value={expiry} onChange={setExpiry} options={EXPIRY_OPTIONS} />
          </div>
        </form>
      )}
    </Dialog>
  );
}

const API_ENDPOINTS = [
  { method: "POST", path: "/ask", desc: "Answer a question" },
  { method: "POST", path: "/search", desc: "Find passages" },
  { method: "GET", path: "/documents", desc: "List documents (metadata only)" },
  { method: "GET", path: "/documents/:id", desc: "One document (metadata only)" },
  { method: "GET", path: "/sources", desc: "List sources" },
] as const;

function ApiDocs() {
  // Set after mount so the server render and the first client render match.
  const [base, setBase] = useState("/api/v1");
  useEffect(() => setBase(`${window.location.origin}/api/v1`), []);
  const example = `curl -X POST ${base}/ask \\
  -H "Authorization: Bearer $NOVIANT_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"question": "Why did we delay the launch?"}'`;
  return (
    <section className="ui-card settings-card" aria-labelledby="settings-api-docs">
      <div className="ui-card-header">
        <div className="settings-card-heading">
          <p className="type-heading" id="settings-api-docs">Using the API</p>
          <p className="type-caption">Send the key as a Bearer token. Answers are JSON with citations.</p>
        </div>
      </div>
      <div className="settings-card-body settings-api-docs">
        <div className="settings-code-wrap">
          <pre className="settings-code settings-code--wrap">{example}</pre>
          <button
            type="button"
            className="ui-icon-btn ui-icon-btn--sm settings-code-copy"
            aria-label="Copy the example request"
            onClick={() => {
              navigator.clipboard
                .writeText(example)
                .then(() => toast.success("Copied the example"))
                .catch(() => toast.error("Couldn't copy. Select the text and copy it yourself."));
            }}
          >
            <Copy size={15} aria-hidden="true" />
          </button>
        </div>
        <ul className="settings-endpoints" aria-label="Endpoints">
          {API_ENDPOINTS.map((e) => (
            <li key={e.method + e.path} className="settings-endpoint">
              <span className={`settings-method settings-method--${e.method.toLowerCase()}`}>{e.method}</span>
              <code className="settings-endpoint__path">{e.path}</code>
              <span className="settings-endpoint__desc">{e.desc}</span>
            </li>
          ))}
        </ul>
        <ul className="settings-api-notes">
          <li>Errors look like <code>{`{"error":{"code":"insufficient_scope","message":"…"}}`}</code>. Over the per-key rate limit you get 429 with Retry-After.</li>
          <li>Keys see only sources shared with everyone, never private sources or restricted documents.</li>
        </ul>
        <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer" className="settings-inline-link settings-api-spec">
          <BookOpen size={14} aria-hidden="true" />
          OpenAPI 3.1 specification
        </a>
      </div>
    </section>
  );
}

export default function ApiKeysTab() {
  const { hasPermission, isLoading: authLoading } = useAuth();
  const canManage = hasPermission(MANAGE_API_KEYS);
  const confirm = useConfirm();

  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setLoadError(null);
    try {
      const data = await apiFetch<{ apiKeys: ApiKey[] }>("/api/settings/api-keys");
      setKeys(data.apiKeys || []);
      setForbidden(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setForbidden(true);
      else setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authLoading) load();
  }, [load, authLoading]);

  useRefreshHandler(() => load(true));

  const revoke = async (key: ApiKey) => {
    const ok = await confirm({
      title: `Revoke "${key.name}"?`,
      description: "Requests with this key stop working immediately. This can't be undone.",
      confirmLabel: "Revoke key",
      tone: "danger",
    });
    if (!ok) return;
    setRevokingId(key.id);
    try {
      await apiFetch(`/api/settings/api-keys?id=${encodeURIComponent(key.id)}`, { method: "DELETE" });
      setKeys((prev) => prev.map((k) => (k.id === key.id ? { ...k, status: "revoked", revokedAt: new Date().toISOString() } : k)));
      toast.success(`Revoked "${key.name}"`);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't revoke the key. Try again."));
    } finally {
      setRevokingId(null);
    }
  };

  if (loading || authLoading) return <SettingsSkeleton rows={2} />;

  const head = <SettingsSectionHead title="API keys" description="Keys for calling Noviant from your own tools and scripts." />;

  if (forbidden || !canManage) {
    return (
      <div className="settings-stack">
        {head}
        <div className="ui-card settings-card">
          <EmptyState compact icon={<Lock />} title="Only members who manage API keys can see them" description="Ask a workspace admin to create a key for you." />
        </div>
        <ApiDocs />
      </div>
    );
  }

  const active = keys.filter((k) => k.status === "active");
  const inactive = keys.filter((k) => k.status !== "active");

  const row = (key: ApiKey) => (
    <div key={key.id} className="settings-row settings-row--key">
      <div className="settings-row-left">
        <div className="settings-row-icon" aria-hidden="true"><Key size={16} /></div>
        <div>
          <p className="settings-row-label">
            {key.name}{" "}
            <span className={`ui-badge ui-badge--${STATUS_BADGE[key.status].tone}`}>{STATUS_BADGE[key.status].label}</span>
          </p>
          <p className="settings-row-desc">
            {key.scopes.length ? key.scopes.join(", ") : "No scopes"} · Created {formatDate(key.createdAt)}
            {" · "}
            {key.lastUsedAt ? `Last used ${formatDate(key.lastUsedAt)}` : "Never used"}
            {key.status === "active" && " · " + (key.expiresAt ? `Expires ${formatDate(key.expiresAt)}` : "Never expires")}
          </p>
        </div>
      </div>
      <div className="settings-row-control">
        <code className="settings-key-chip" aria-label={`Key starts with ${key.prefix}`}>
          {key.prefix}
          <span className="settings-key-chip__mask" aria-hidden="true">••••••••</span>
        </code>
        {key.status !== "revoked" && (
          <button
            type="button"
            className="ui-btn ui-btn--ghost ui-btn--sm settings-danger-ghost"
            onClick={() => revoke(key)}
            disabled={revokingId === key.id}
          >
            <Trash2 size={16} aria-hidden="true" /> {revokingId === key.id ? "Revoking…" : "Revoke"}
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="settings-stack">
      {head}

      {loadError ? (
        <ErrorState title="Couldn't load API keys" message={loadError} onRetry={() => load()} />
      ) : (
        <div className="ui-card settings-card">
          <div className="ui-card-header settings-toolbar">
            <div className="settings-card-heading">
              <p className="type-heading">Active keys</p>
              <p className="type-caption">{active.length === 1 ? "1 key" : `${active.length} keys`} can call the API.</p>
            </div>
            <button type="button" className="ui-btn ui-btn--primary" onClick={() => setCreating(true)}>
              <Plus size={16} aria-hidden="true" /> Create key
            </button>
          </div>
          {active.length === 0 ? (
            <EmptyState compact icon={<Key />} title="No active keys" description="Create a key to ask questions or search from your own tools." />
          ) : (
            active.map(row)
          )}
        </div>
      )}

      {inactive.length > 0 && (
        <div className="ui-card settings-card">
          <div className="ui-card-header">
            <div className="settings-card-heading">
              <p className="type-heading">Revoked and expired</p>
              <p className="type-caption">Kept for the record. They can&apos;t be used.</p>
            </div>
          </div>
          {inactive.map(row)}
        </div>
      )}

      <ApiDocs />

      <CreateKeyDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(key) => setKeys((prev) => [key, ...prev])}
      />
    </div>
  );
}
