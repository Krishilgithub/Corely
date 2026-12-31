"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Archive, Clock, Download, FileClock, MessageSquare, Trash2, UserX, Unplug } from "lucide-react";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/feedback";
import { Select } from "@/components/ui/select";
import { useAuth } from "@/app/lib/auth-context";
import { formatDate, formatDateTime, FieldError, ReadOnlyNote, SettingsSectionHead, SettingsSkeleton } from "./shared";

interface Retention {
  chatHistoryDays: number | null;
  auditLogDays: number | null;
  disconnectedSourceDocumentsDays: number | null;
}

interface DataExport {
  id: string;
  scope: "user" | "workspace";
  status: "queued" | "running" | "ready" | "failed" | "expired";
  sizeBytes: number | null;
  error: string | null;
  createdAt: string;
  expiresAt: string | null;
  mine: boolean;
}

interface DeletionStatus {
  workspaceName: string;
  deletionRequestedAt: string | null;
  deletionScheduledFor: string | null;
  graceDays: number;
}

interface Blocker {
  workspaceName: string;
  message: string;
}

interface Member {
  id: string;
  name: string | null;
  email: string;
  isCurrentUser: boolean;
}

const FOREVER = "forever";
const RETENTION_FIELDS: {
  key: keyof Retention;
  label: string;
  desc: string;
  icon: typeof Clock;
  options: number[];
}[] = [
  {
    key: "chatHistoryDays",
    label: "Chat history",
    desc: "Conversations with no activity for this long are deleted, with their messages.",
    icon: MessageSquare,
    options: [30, 90, 180, 365, 730],
  },
  {
    key: "auditLogDays",
    label: "Audit log",
    desc: "Audit entries older than this are deleted. At least 90 days.",
    icon: FileClock,
    options: [90, 180, 365, 730, 1825, 2555],
  },
  {
    key: "disconnectedSourceDocumentsDays",
    label: "Documents of disconnected sources",
    desc: "When a source stops syncing (error, revoked access) for this long, its indexed documents are deleted. The source stays so it can be reconnected.",
    icon: Unplug,
    options: [7, 30, 90, 180],
  },
];

function daysLabel(d: number): string {
  if (d % 365 === 0) return d === 365 ? "1 year" : `${d / 365} years`;
  return `${d} days`;
}

function sizeLabel(bytes: number | null): string {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

const EXPORT_STATUS: Record<DataExport["status"], { tone: string; label: string }> = {
  queued: { tone: "warning", label: "Queued" },
  running: { tone: "warning", label: "Preparing" },
  ready: { tone: "success", label: "Ready" },
  failed: { tone: "error", label: "Failed" },
  expired: { tone: "neutral", label: "Expired" },
};

/** A dialog that asks the person to type a value (workspace name, email) before a destructive action. */
function TypeToConfirmDialog({
  open,
  onClose,
  title,
  description,
  expected,
  fieldLabel,
  confirmLabel,
  onConfirm,
  caseInsensitive = false,
}: {
  caseInsensitive?: boolean;
  open: boolean;
  onClose: () => void;
  title: string;
  description: React.ReactNode;
  expected: string;
  fieldLabel: string;
  confirmLabel: string;
  onConfirm: (typed: string) => Promise<void>;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const norm = (v: string) => (caseInsensitive ? v.trim().toLowerCase() : v.trim());
  const matches = expected.trim().length > 0 && norm(value) === norm(expected);

  const close = () => {
    if (busy) return;
    setValue("");
    setErr(null);
    onClose();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!matches) {
      setErr(`Type ${fieldLabel.toLowerCase()} exactly to confirm.`);
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await onConfirm(value.trim());
      setValue("");
      onClose();
    } catch (error) {
      setErr(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      dismissible={!busy}
      title={title}
      description={description}
      footer={
        <>
          <button type="button" className="ui-btn ui-btn--secondary" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="settings-type-confirm" className="ui-btn ui-btn--danger-solid" disabled={busy || !matches}>
            {busy ? "Working…" : confirmLabel}
          </button>
        </>
      }
    >
      <form id="settings-type-confirm" className="settings-form" onSubmit={submit} noValidate>
        <div className="settings-field">
          <label htmlFor="settings-type-confirm-input" className="settings-row-label">
            Type <strong>{expected}</strong> to confirm
          </label>
          <input
            id="settings-type-confirm-input"
            className="ui-input"
            value={value}
            autoComplete="off"
            autoCapitalize="none"
            onChange={(e) => setValue(e.target.value)}
            aria-invalid={err ? true : undefined}
            aria-describedby={err ? "settings-type-confirm-error" : undefined}
          />
          <FieldError id="settings-type-confirm-error" message={err} />
        </div>
      </form>
    </Dialog>
  );
}

export default function DataPrivacyTab() {
  const { user, hasPermission, isLoading: authLoading } = useAuth();
  const canManageSettings = hasPermission("settings:manage");
  const canManageMembers = hasPermission("members:manage");
  const canListMembers = hasPermission("teams:manage");

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retention, setRetention] = useState<Retention | null>(null);
  const [savingKey, setSavingKey] = useState<keyof Retention | null>(null);
  const [exports, setExports] = useState<DataExport[]>([]);
  const [storage, setStorage] = useState<"supabase" | "database">("database");
  const [requesting, setRequesting] = useState<"user" | "workspace" | null>(null);
  const [deletion, setDeletion] = useState<DeletionStatus | null>(null);
  const [blockers, setBlockers] = useState<Blocker[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [eraseTarget, setEraseTarget] = useState("");
  const [dialog, setDialog] = useState<"erase" | "account" | "workspace" | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setLoadError(null);
    try {
      const [r, e, d, a] = await Promise.all([
        apiFetch<{ retention: Retention }>("/api/compliance/retention"),
        apiFetch<{ exports: DataExport[]; storage: "supabase" | "database" }>("/api/exports"),
        apiFetch<DeletionStatus>("/api/workspace-deletion"),
        apiFetch<{ blockers: Blocker[] }>("/api/compliance/account"),
      ]);
      setRetention(r.retention);
      setExports(e.exports);
      setStorage(e.storage);
      setDeletion(d);
      setBlockers(a.blockers);
      if (canManageMembers && canListMembers) {
        const m = await apiFetch<{ members: Member[] }>("/api/workspace/members").catch(() => null);
        setMembers((m?.members ?? []).filter((x) => !x.isCurrentUser));
      }
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [canManageMembers, canListMembers]);

  useEffect(() => {
    if (!authLoading) load();
  }, [load, authLoading]);

  useRefreshHandler(() => load(true));

  // While an export is being prepared, check again every few seconds.
  const pending = exports.some((e) => e.status === "queued" || e.status === "running");
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(async () => {
      const e = await apiFetch<{ exports: DataExport[] }>("/api/exports").catch(() => null);
      if (e) setExports(e.exports);
    }, 5000);
    return () => clearInterval(t);
  }, [pending]);

  const saveRetention = async (key: keyof Retention, raw: string) => {
    if (!retention) return;
    const next = { ...retention, [key]: raw === FOREVER ? null : Number(raw) };
    const previous = retention;
    setRetention(next);
    setSavingKey(key);
    try {
      await apiFetch("/api/compliance/retention", { method: "PUT", json: next });
      toast.success("Retention updated. It applies at the next nightly clean-up.");
    } catch (err) {
      setRetention(previous);
      toast.error(errorMessage(err, "Couldn't save retention. Try again."));
    } finally {
      setSavingKey(null);
    }
  };

  const requestExport = async (scope: "user" | "workspace") => {
    setRequesting(scope);
    try {
      const res = await apiFetch<{ export: DataExport }>("/api/exports", { method: "POST", json: { scope } });
      setExports((prev) => [res.export, ...prev]);
      toast.success("Export requested. We'll notify you when it's ready to download.");
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't request the export. Try again."));
    } finally {
      setRequesting(null);
    }
  };

  const cancelDeletion = async () => {
    setCancelling(true);
    try {
      await apiFetch("/api/workspace-deletion", { method: "DELETE" });
      toast.success("Deletion cancelled. The workspace will be kept.");
      await load(true);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't cancel deletion. Try again."));
    } finally {
      setCancelling(false);
    }
  };

  if (loading || authLoading) return <SettingsSkeleton rows={4} />;

  const head = <SettingsSectionHead title="Data & privacy" description="How long Noviant keeps your data, exports, and deletion." />;
  if (loadError) {
    return (
      <div className="settings-stack">
        {head}
        <ErrorState title="Couldn't load data & privacy settings" message={loadError} onRetry={() => load()} />
      </div>
    );
  }

  const target = members.find((m) => m.id === eraseTarget) ?? null;
  const pendingDeletion = deletion?.deletionScheduledFor ? deletion : null;

  return (
    <div className="settings-stack">
      {head}

      {pendingDeletion && (
        <section className="ui-card settings-card" role="alert" style={{ borderColor: "var(--error)" }}>
          <div className="settings-row">
            <div className="settings-row-left">
              <div className="settings-row-icon" aria-hidden="true" style={{ color: "var(--error)" }}><AlertTriangle size={16} /></div>
              <div>
                <p className="settings-row-label">This workspace will be deleted on {formatDate(pendingDeletion.deletionScheduledFor!)}</p>
                <p className="settings-row-desc">
                  Everything in it (sources, documents, chats, memory, members&apos; access) will be removed for good. The API is turned off until then.
                </p>
              </div>
            </div>
            {canManageSettings && (
              <div className="settings-row-control">
                <button type="button" className="ui-btn ui-btn--secondary" onClick={cancelDeletion} disabled={cancelling}>
                  {cancelling ? "Cancelling…" : "Cancel deletion"}
                </button>
              </div>
            )}
          </div>
        </section>
      )}

      {/* ── Retention ── */}
      <section className="ui-card settings-card" aria-labelledby="settings-retention">
        <div className="ui-card-header">
          <div className="settings-card-heading">
            <p className="type-heading" id="settings-retention">Retention</p>
            <p className="type-caption">Applied every night. Shorter periods delete data for good.</p>
          </div>
        </div>
        {retention &&
          RETENTION_FIELDS.map((f) => {
            const Icon = f.icon;
            const value = retention[f.key];
            const options = [
              { value: FOREVER, label: f.key === "disconnectedSourceDocumentsDays" ? "Keep" : "Keep forever" },
              ...f.options.map((d) => ({ value: String(d), label: daysLabel(d) })),
              ...(value && !f.options.includes(value) ? [{ value: String(value), label: daysLabel(value) }] : []),
            ];
            return (
              <div key={f.key} className="settings-row">
                <div className="settings-row-left">
                  <div className="settings-row-icon" aria-hidden="true"><Icon size={16} /></div>
                  <div>
                    <p className="settings-row-label">{f.label}</p>
                    <p className="settings-row-desc">{f.desc}</p>
                  </div>
                </div>
                <div className="settings-row-control">
                  <Select
                    className="settings-select"
                    aria-label={f.label}
                    value={value ? String(value) : FOREVER}
                    onChange={(v) => saveRetention(f.key, v)}
                    disabled={!canManageSettings || savingKey !== null}
                    options={options}
                  />
                </div>
              </div>
            );
          })}
        {!canManageSettings && (
          <div className="settings-card-footer settings-card-footer--start">
            <ReadOnlyNote>Only workspace admins can change retention.</ReadOnlyNote>
          </div>
        )}
      </section>

      {/* ── Exports ── */}
      <section className="ui-card settings-card" aria-labelledby="settings-exports">
        <div className="ui-card-header settings-toolbar" style={{ flexWrap: "wrap", gap: 8 }}>
          <div className="settings-card-heading">
            <p className="type-heading" id="settings-exports">Export data</p>
            <p className="type-caption">A ZIP of JSON files. Download links work for 7 days.</p>
          </div>
          <span style={{ flex: 1 }} />
          <button type="button" className="ui-btn ui-btn--secondary" onClick={() => requestExport("user")} disabled={requesting !== null}>
            <Download size={16} aria-hidden="true" /> {requesting === "user" ? "Requesting…" : "Export my data"}
          </button>
          {canManageSettings && (
            <button type="button" className="ui-btn ui-btn--secondary" onClick={() => requestExport("workspace")} disabled={requesting !== null}>
              <Archive size={16} aria-hidden="true" /> {requesting === "workspace" ? "Requesting…" : "Export workspace"}
            </button>
          )}
        </div>
        <div className="settings-row" style={{ display: "block" }}>
          <p className="settings-row-desc">
            <strong>My data</strong>: your profile, sign-in sessions, connected accounts, the chats you started, memories you wrote and your notifications.
            {canManageSettings && (
              <>
                {" "}
                <strong>Workspace</strong>: members, roles, teams, projects, sources, documents, memory, shared chats and the audit log. Tokens, passwords and other secrets are never exported, nor content you can&apos;t read in Noviant yourself (private sources, restricted documents, others&apos; private chats).
              </>
            )}
            {storage === "database" && " Large workspace exports need Supabase Storage to be configured."}
          </p>
        </div>
        {exports.length > 0 &&
          exports.map((e) => (
            <div key={e.id} className="settings-row">
              <div className="settings-row-left">
                <div className="settings-row-icon" aria-hidden="true"><Archive size={16} /></div>
                <div>
                  <p className="settings-row-label">
                    {e.scope === "workspace" ? "Workspace export" : "My data"}{" "}
                    <span className={`ui-badge ui-badge--${EXPORT_STATUS[e.status].tone}`}>{EXPORT_STATUS[e.status].label}</span>
                  </p>
                  <p className="settings-row-desc">
                    Requested {formatDateTime(e.createdAt)}
                    {e.status === "ready" && e.expiresAt && ` · ${sizeLabel(e.sizeBytes)} · available until ${formatDate(e.expiresAt)}`}
                    {e.status === "failed" && e.error && ` · ${e.error}`}
                  </p>
                </div>
              </div>
              {e.status === "ready" && (
                <div className="settings-row-control">
                  <a className="ui-btn ui-btn--secondary ui-btn--sm" href={`/api/exports/${e.id}`}>
                    <Download size={14} aria-hidden="true" /> Download
                  </a>
                </div>
              )}
            </div>
          ))}
      </section>

      {/* ── Erasure (admins) ── */}
      {canManageMembers && canListMembers && (
        <section className="ui-card settings-card" aria-labelledby="settings-erasure">
          <div className="ui-card-header">
            <div className="settings-card-heading">
              <p className="type-heading" id="settings-erasure">Erase a member&apos;s personal data</p>
              <p className="type-caption">
                For a data-subject erasure request. Deletes their chats, memories they wrote, notifications, sessions, exports and connected accounts, and removes their name and IP from audit entries. Their account stays.
              </p>
            </div>
          </div>
          <div className="settings-row">
            <div className="settings-row-left">
              <div className="settings-row-icon settings-row-icon--danger" aria-hidden="true"><UserX size={16} /></div>
              <div>
                <p className="settings-row-label">Member</p>
              </div>
            </div>
            <div className="settings-row-control" style={{ gap: 8 }}>
              <Select
                className="settings-select"
                aria-label="Member to erase"
                value={eraseTarget}
                onChange={setEraseTarget}
                options={[{ value: "", label: "Pick a member" }, ...members.map((m) => ({ value: m.id, label: m.name || m.email }))]}
              />
              <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm settings-danger-ghost" disabled={!target} onClick={() => setDialog("erase")}>
                <Trash2 size={16} aria-hidden="true" /> Erase
              </button>
            </div>
          </div>
        </section>
      )}

      {/* ── Danger zone ── */}
      <section className="ui-card settings-card settings-danger-zone" aria-labelledby="settings-danger">
        <div className="ui-card-header">
          <div className="settings-card-heading">
            <p className="type-heading" id="settings-danger">Danger zone</p>
            <p className="type-caption">Permanent actions. Each one asks you to type a confirmation first.</p>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-left">
            <div className="settings-row-icon settings-row-icon--danger" aria-hidden="true"><UserX size={16} /></div>
            <div>
              <p className="settings-row-label">Delete my account</p>
              <p className="settings-row-desc">
                {blockers.length > 0
                  ? blockers.map((b) => b.message).join(" ")
                  : "Deletes your account and personal data in every workspace. Workspace tools you connected are handed to an admin; your mailbox and calendar sources are deleted."}
              </p>
            </div>
          </div>
          <div className="settings-row-control">
            <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm settings-danger-outline" disabled={blockers.length > 0} onClick={() => setDialog("account")}>
              <Trash2 size={16} aria-hidden="true" /> Delete account
            </button>
          </div>
        </div>
        {canManageSettings && !pendingDeletion && (
          <div className="settings-row">
            <div className="settings-row-left">
              <div className="settings-row-icon settings-row-icon--danger" aria-hidden="true"><AlertTriangle size={16} /></div>
              <div>
                <p className="settings-row-label">Delete this workspace</p>
                <p className="settings-row-desc">
                  Scheduled {deletion?.graceDays ?? 30} days ahead so it can be cancelled. Then everything in the workspace is deleted for good and admins are emailed.
                </p>
              </div>
            </div>
            <div className="settings-row-control">
              <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm settings-danger-outline" onClick={() => setDialog("workspace")}>
                <Trash2 size={16} aria-hidden="true" /> Delete workspace
              </button>
            </div>
          </div>
        )}
      </section>

      <TypeToConfirmDialog
        open={dialog === "erase" && !!target}
        onClose={() => setDialog(null)}
        title={`Erase ${target?.name || target?.email || "member"}'s personal data?`}
        description="This can't be undone. Documents from shared workspace tools are kept."
        expected={target?.email ?? ""}
        fieldLabel="their email"
        caseInsensitive
        confirmLabel="Erase personal data"
        onConfirm={async () => {
          const res = await apiFetch<{ summary: Record<string, number> }>("/api/compliance/erasure", {
            method: "POST",
            json: { userId: target!.id, confirmEmail: target!.email },
          });
          setEraseTarget("");
          toast.success(`Erased: ${res.summary.chats ?? 0} chats, ${res.summary.memories ?? 0} memories, ${res.summary.auditRowsAnonymised ?? 0} audit entries anonymised`);
        }}
      />
      <TypeToConfirmDialog
        open={dialog === "account"}
        onClose={() => setDialog(null)}
        title="Delete your account?"
        description="Your account and personal data are deleted for good and you'll be signed out."
        expected={user?.email ?? ""}
        fieldLabel="your email"
        caseInsensitive
        confirmLabel="Delete my account"
        onConfirm={async (typed) => {
          await apiFetch("/api/compliance/account", { method: "DELETE", json: { confirmEmail: typed } });
          window.location.href = "/";
        }}
      />
      <TypeToConfirmDialog
        open={dialog === "workspace"}
        onClose={() => setDialog(null)}
        title="Delete this workspace?"
        description={`It will be deleted in ${deletion?.graceDays ?? 30} days. Any admin can cancel until then. Every member is notified.`}
        expected={deletion?.workspaceName ?? ""}
        fieldLabel="the workspace name"
        confirmLabel="Schedule deletion"
        onConfirm={async (typed) => {
          await apiFetch("/api/workspace-deletion", { method: "POST", json: { confirmName: typed } });
          toast.success("Workspace deletion scheduled");
          await load(true);
        }}
      />
    </div>
  );
}
