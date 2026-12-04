"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { CalendarRange, Download, FileClock, Filter, Lock, ShieldAlert, ShieldCheck, User } from "lucide-react";
import { apiFetch, ApiError, errorMessage } from "@/lib/client-api";
import { useIsCompact, useRefreshHandler } from "@/lib/mobile";
import { ErrorState, Pagination } from "@/components/ui/feedback";
import { EmptyState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import { Dialog } from "@/components/ui/dialog";
import { ListGroup, ListRow } from "@/components/ui/list-group";
import { TopBarActions } from "@/app/dashboard/components/mobile/TopBarActions";
import { formatDateTime, PickerSheet, SettingsSectionHead } from "./shared";

const PAGE_SIZE = 25;

interface AuditLogRow {
  id: string;
  action: string;
  details: string;
  createdAt: string;
  ipAddress: string | null;
  hash: string | null;
  user: { id: string; name: string | null; email: string } | null;
}

interface Actor {
  id: string;
  name: string | null;
  email: string;
}

interface AuditLogResponse {
  logs: AuditLogRow[];
  actions?: string[];
  actors?: Actor[];
  retentionDays?: number | null;
  pagination: { total: number; limit: number; offset?: number };
}

interface VerifyResult {
  ok: boolean;
  checked: number;
  unchained: number;
  problems: number;
  firstProblem: { id: string; createdAt: string; action: string; problem: string } | null;
  verifiedAt: string;
}

/** "member_role_changed" → "Member role changed" */
function actionLabel(action: string): string {
  const words = action.replace(/[_.:-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : action;
}

const DETAIL_LABELS: Record<string, string> = {
  memberEmail: "Member",
  memberEmails: "Members",
  fromRole: "From",
  toRole: "To",
  role: "Role",
  teamName: "Team",
  fromName: "Old name",
  toName: "New name",
  fromSlug: "Old slug",
  toSlug: "New slug",
  fromFocus: "Old focus",
  toFocus: "New focus",
  name: "Name",
  emailSent: "Email sent",
  settings: "Settings",
  permissions: "Permissions",
  scopes: "Scopes",
  scope: "Scope",
  title: "Title",
};
// IDs and timestamps add noise; the time column already shows when it happened.
const HIDDEN_DETAILS = new Set(["timestamp", "memberId", "teamId", "keyId"]);

function valueText(v: unknown): string {
  if (Array.isArray(v)) return v.map(valueText).join(", ");
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (v && typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Turns the stored details (JSON or plain text) into one readable line. */
function detailsText(details: string): string {
  if (!details) return "";
  try {
    const parsed: unknown = JSON.parse(details);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return String(parsed);
    return Object.entries(parsed as Record<string, unknown>)
      .filter(([k, v]) => !HIDDEN_DETAILS.has(k) && v !== undefined && v !== null && v !== "")
      .map(([k, v]) => `${DETAIL_LABELS[k] ?? k}: ${valueText(v)}`)
      .join(" · ");
  } catch {
    return details;
  }
}

function actorText(row: AuditLogRow): string {
  if (!row.user) return "System or removed user";
  return row.user.name || row.user.email;
}

const PROBLEM_LABELS: Record<string, string> = {
  hash_mismatch: "an entry was changed after it was written",
  broken_link: "an entry before it is missing or out of order",
  actor_mismatch: "the entry's actor was changed",
};

export default function AuditLogTab() {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState("");
  const [actor, setActor] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [rows, setRows] = useState<AuditLogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [actions, setActions] = useState<string[]>([]);
  const [actors, setActors] = useState<Actor[]>([]);
  const [retentionDays, setRetentionDays] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verify, setVerify] = useState<VerifyResult | null>(null);
  const compact = useIsCompact();
  const [sheet, setSheet] = useState<"action" | "actor" | "dates" | null>(null);

  const filterParams = useMemo(() => {
    const p = new URLSearchParams();
    if (action) p.set("action", action);
    if (actor) p.set("userId", actor);
    if (from) p.set("from", from);
    if (to) p.set("to", to);
    return p;
  }, [action, actor, from, to]);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams(filterParams);
      params.set("limit", String(PAGE_SIZE));
      params.set("offset", String((page - 1) * PAGE_SIZE));
      const data = await apiFetch<AuditLogResponse>(`/api/audit-logs?${params}`);
      setRows(data.logs || []);
      setTotal(data.pagination?.total ?? 0);
      if (data.actions) setActions(data.actions);
      if (data.actors) setActors(data.actors);
      setRetentionDays(data.retentionDays ?? null);
      setForbidden(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setForbidden(true);
      else setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [page, filterParams]);

  useEffect(() => {
    load();
  }, [load]);

  // Pull to refresh (phones): reload this page of entries without the skeleton.
  useRefreshHandler(() => load(true));

  const exportHref = `/api/audit-logs/export${filterParams.toString() ? `?${filterParams}` : ""}`;
  const filtered = Boolean(action || actor || from || to);

  const runVerify = async () => {
    setVerifying(true);
    try {
      const result = await apiFetch<VerifyResult>("/api/audit-logs/verify", { method: "POST" });
      setVerify(result);
      if (result.ok) toast.success(`Audit log intact: ${result.checked.toLocaleString()} entries checked`);
      else toast.error("The audit log failed verification");
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't verify the audit log. Try again."));
    } finally {
      setVerifying(false);
    }
  };

  const clearFilters = () => {
    setAction("");
    setActor("");
    setFrom("");
    setTo("");
    setPage(1);
  };

  const head = (
    <SettingsSectionHead
      title="Audit log"
      description={
        <>
          Security and data actions in this workspace, newest first. Entries are hash-chained so changes can be detected.
          {retentionDays ? ` Kept for ${retentionDays} days.` : " Kept until you set a retention period in Data & privacy."}
        </>
      }
    />
  );

  if (forbidden) {
    return (
      <div className="settings-stack">
        {head}
        <div className="ui-card settings-card">
          <EmptyState compact icon={<Lock />} title="Only members with audit access can view the audit log" description="Ask an admin if you need to know who changed something." />
        </div>
      </div>
    );
  }

  const actionOptions = [{ value: "", label: "All actions" }, ...actions.map((a) => ({ value: a, label: actionLabel(a) }))];
  const actorOptions = [{ value: "", label: "Everyone" }, ...actors.map((a) => ({ value: a.id, label: a.name || a.email, hint: a.name ? a.email : undefined }))];
  const dateLabel = from || to ? `${from || "…"} – ${to || "…"}` : "Any time";

  const verifyCard = verify && (
    <div className="ui-card settings-card" role="status">
      <div className="settings-row">
        <div className="settings-row-left">
          <div className="settings-row-icon" aria-hidden="true" style={{ color: verify.ok ? "var(--success)" : "var(--error)" }}>
            {verify.ok ? <ShieldCheck size={16} /> : <ShieldAlert size={16} />}
          </div>
          <div>
            <p className="settings-row-label">{verify.ok ? "Audit log intact" : "Audit log failed verification"}</p>
            <p className="settings-row-desc">
              {verify.checked.toLocaleString()} chained entr{verify.checked === 1 ? "y" : "ies"} checked {formatDateTime(verify.verifiedAt)}.
              {verify.unchained > 0 && ` ${verify.unchained.toLocaleString()} older entr${verify.unchained === 1 ? "y predates" : "ies predate"} the chain and can't be checked.`}
              {!verify.ok && verify.firstProblem &&
                ` ${verify.problems} problem${verify.problems === 1 ? "" : "s"}; first at the "${actionLabel(verify.firstProblem.action)}" entry of ${formatDateTime(verify.firstProblem.createdAt)}: ${PROBLEM_LABELS[verify.firstProblem.problem] ?? verify.firstProblem.problem}.`}
            </p>
          </div>
        </div>
      </div>
    </div>
  );

  const dateDialog = (
    <Dialog
      open={sheet === "dates"}
      onClose={() => setSheet(null)}
      title="Date range"
      size="sm"
      footer={
        <button type="button" className="ui-btn ui-btn--primary" onClick={() => setSheet(null)}>
          Done
        </button>
      }
    >
      <div className="settings-form">
        <div className="settings-field">
          <label htmlFor="audit-from-sheet" className="settings-row-label">From</label>
          <input id="audit-from-sheet" type="date" className="ui-input" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
        </div>
        <div className="settings-field">
          <label htmlFor="audit-to-sheet" className="settings-row-label">To</label>
          <input id="audit-to-sheet" type="date" className="ui-input" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
        </div>
      </div>
    </Dialog>
  );

  const emptyState = (
    <EmptyState
      compact
      icon={<FileClock />}
      title={filtered ? "No entries match these filters" : "No audit entries yet"}
      description={filtered ? "Change or clear the filters." : "Sign-ins, role changes, source and key changes, exports and deletions will appear here."}
    />
  );

  // ── Phones: filter rows, then entries as rows (action, actor and time, details) ──
  if (compact) {
    return (
      <div className="settings-stack">
        {head}
        <TopBarActions>
          <a className="mtb-icon-btn press" aria-label="Download the filtered entries as CSV" href={exportHref} download>
            <Download size={20} aria-hidden="true" />
          </a>
        </TopBarActions>

        <ListGroup>
          <ListRow icon={Filter} tone="slate" label="Action" value={actionOptions.find((o) => o.value === action)?.label ?? "All actions"} onClick={() => setSheet("action")} />
          <ListRow icon={User} tone="blue" label="Actor" value={actorOptions.find((o) => o.value === actor)?.label ?? "Everyone"} onClick={() => setSheet("actor")} />
          <ListRow icon={CalendarRange} tone="teal" label="Dates" value={dateLabel} onClick={() => setSheet("dates")} />
          <ListRow icon={ShieldCheck} tone="green" label={verifying ? "Verifying…" : "Verify integrity"} onClick={verifying ? undefined : runVerify} chevron={false} />
        </ListGroup>

        {verifyCard}

        {error ? (
          <ErrorState title="Couldn't load the audit log" message={error} onRetry={() => load()} />
        ) : loading ? (
          <div className="ui-list-group__card settings-loading-rows" aria-busy="true">
            <span className="sr-only">Loading audit log…</span>
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="ui-skeleton" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <div className="ui-card settings-card">{emptyState}</div>
        ) : (
          <ListGroup title={total === 1 ? "1 entry" : `${total.toLocaleString()} entries`}>
            {rows.map((row) => {
              const details = detailsText(row.details);
              return (
                <div key={row.id} className="ui-list-row settings-audit-row">
                  <span className="ui-list-row__main">
                    <span className="ui-list-row__text">
                      <span className="ui-list-row__label">{actionLabel(row.action)}</span>
                      <span className="ui-list-row__hint">
                        {actorText(row)} · <time dateTime={row.createdAt}>{formatDateTime(row.createdAt)}</time>
                      </span>
                      {details && <span className="settings-audit-row__details">{details}</span>}
                    </span>
                  </span>
                </div>
              );
            })}
          </ListGroup>
        )}

        {!error && !loading && (
          <div className="settings-pagination settings-pagination--bare">
            <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} noun="events" />
          </div>
        )}

        <PickerSheet
          open={sheet === "action"}
          onClose={() => setSheet(null)}
          title="Filter by action"
          options={actionOptions}
          value={action}
          onPick={(v) => { setSheet(null); setAction(v); setPage(1); }}
        />
        <PickerSheet
          open={sheet === "actor"}
          onClose={() => setSheet(null)}
          title="Filter by actor"
          options={actorOptions}
          value={actor}
          onPick={(v) => { setSheet(null); setActor(v); setPage(1); }}
        />
        {dateDialog}
      </div>
    );
  }

  return (
    <div className="settings-stack">
      {head}

      {verifyCard}

      <div className="ui-card settings-card">
        <div className="ui-card-header">
          <div className="settings-card-heading">
            <h3 className="type-heading">Entries</h3>
            <p className="type-caption tabular">
              {loading ? "Loading…" : `${total.toLocaleString()} ${total === 1 ? "entry" : "entries"}${filtered ? " match these filters" : ""}`}
            </p>
          </div>
          <div className="settings-toolbar">
            <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={runVerify} disabled={verifying}>
              <ShieldCheck size={15} aria-hidden="true" /> {verifying ? "Verifying…" : "Verify integrity"}
            </button>
            <a className="ui-btn ui-btn--secondary ui-btn--sm" href={exportHref} download aria-disabled={total === 0}>
              <Download size={15} aria-hidden="true" /> Export CSV{filtered ? " (filtered)" : ""}
            </a>
          </div>
        </div>
        <div className="settings-filterbar">
          <Select size="sm" className="settings-select settings-select--filter" aria-label="Filter by action" value={action} onChange={(v) => { setAction(v); setPage(1); }} options={actionOptions} />
          <Select size="sm" className="settings-select settings-select--filter" aria-label="Filter by actor" value={actor} onChange={(v) => { setActor(v); setPage(1); }} options={actorOptions} />
          <div className="settings-daterange" role="group" aria-label="Date range">
            <CalendarRange size={15} className="settings-daterange__icon" aria-hidden="true" />
            <label className="sr-only" htmlFor="audit-from">From date</label>
            <input id="audit-from" type="date" className="settings-daterange__input" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
            <span className="settings-daterange__sep" aria-hidden="true">–</span>
            <label className="sr-only" htmlFor="audit-to">To date</label>
            <input id="audit-to" type="date" className="settings-daterange__input" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
          </div>
          {filtered && (
            <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={clearFilters}>
              Clear
            </button>
          )}
        </div>

        {error ? (
          <div className="settings-card-body">
            <ErrorState title="Couldn't load the audit log" message={error} onRetry={() => load()} />
          </div>
        ) : loading ? (
          <div className="settings-card-body settings-skeleton-list" aria-busy="true">
            <span className="sr-only">Loading audit log…</span>
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="ui-skeleton" style={{ height: 36, borderRadius: 8 }} />
            ))}
          </div>
        ) : rows.length === 0 ? (
          emptyState
        ) : (
          <div className="settings-table-scroll" tabIndex={0} role="region" aria-label="Audit log entries">
            <table className="ui-table settings-table">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Actor</th>
                  <th scope="col">Action</th>
                  <th scope="col">Details</th>
                  <th scope="col">IP</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="settings-table-muted">
                      <time dateTime={row.createdAt}>{formatDateTime(row.createdAt)}</time>
                    </td>
                    <td className="settings-table-muted">{actorText(row)}</td>
                    <td className="settings-table-strong"><span className="settings-action-pill">{actionLabel(row.action)}</span></td>
                    <td className="settings-table-details">{detailsText(row.details)}</td>
                    <td className="settings-table-mono">{row.ipAddress ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!error && !loading && (
          <div className="settings-pagination">
            <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} noun="events" />
          </div>
        )}
      </div>
      {dateDialog}
    </div>
  );
}
