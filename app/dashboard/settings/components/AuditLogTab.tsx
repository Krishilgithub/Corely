"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, FileClock, Filter, Lock } from "lucide-react";
import { apiFetch, ApiError, errorMessage } from "@/lib/client-api";
import { useIsCompact, useRefreshHandler } from "@/lib/mobile";
import { ErrorState, Pagination } from "@/components/ui/feedback";
import { EmptyState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import { ListGroup, ListRow } from "@/components/ui/list-group";
import { TopBarActions } from "@/app/dashboard/components/mobile/TopBarActions";
import { formatDateTime, PickerSheet, SettingsSectionHead } from "./shared";

const PAGE_SIZE = 25;

interface AuditLogRow {
  id: string;
  action: string;
  details: string;
  createdAt: string;
  user: { id: string; name: string | null; email: string } | null;
}

interface AuditLogResponse {
  logs: AuditLogRow[];
  actions?: string[];
  pagination: { total: number; limit: number; offset?: number };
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
};
// IDs and timestamps add noise; the time column already shows when it happened.
const HIDDEN_DETAILS = new Set(["timestamp", "memberId", "teamId", "keyId"]);

/** Turns the stored details (JSON or plain text) into one readable line. */
function detailsText(details: string): string {
  if (!details) return "";
  try {
    const parsed: unknown = JSON.parse(details);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return String(parsed);
    return Object.entries(parsed as Record<string, unknown>)
      .filter(([k, v]) => !HIDDEN_DETAILS.has(k) && v !== undefined && v !== null && v !== "")
      .map(([k, v]) => {
        const value = Array.isArray(v) ? v.join(", ") : typeof v === "boolean" ? (v ? "yes" : "no") : String(v);
        return `${DETAIL_LABELS[k] ?? k}: ${value}`;
      })
      .join(" · ");
  } catch {
    return details;
  }
}

function actorText(row: AuditLogRow): string {
  if (!row.user) return "System or removed user";
  return row.user.name || row.user.email;
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export default function AuditLogTab() {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState("");
  const [rows, setRows] = useState<AuditLogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [actions, setActions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const compact = useIsCompact();
  const [filterOpen, setFilterOpen] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE) });
      if (action) params.set("action", action);
      const data = await apiFetch<AuditLogResponse>(`/api/audit-logs?${params}`);
      setRows(data.logs || []);
      setTotal(data.pagination?.total ?? 0);
      if (data.actions) setActions(data.actions);
      setForbidden(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setForbidden(true);
      else setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [page, action]);

  useEffect(() => {
    load();
  }, [load]);

  // Pull to refresh (phones): reload this page of entries without the skeleton.
  useRefreshHandler(() => load(true));

  const exportCsv = () => {
    const header = ["time", "actor", "action", "details"].join(",");
    const lines = rows.map((r) =>
      [new Date(r.createdAt).toISOString(), actorText(r), r.action, detailsText(r.details)].map(csvCell).join(",")
    );
    const blob = new Blob([[header, ...lines].join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `corely-audit-log-page-${page}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const head = <SettingsSectionHead title="Audit log" description="A record of admin actions in this workspace, newest first." />;

  if (forbidden) {
    return (
      <div className="settings-stack">
        {head}
        <div className="ui-card settings-card">
          <EmptyState compact icon={<Lock />} title="Only workspace admins can view the audit log" description="Ask an admin if you need to know who changed something." />
        </div>
      </div>
    );
  }

  const actionOptions = [{ value: "", label: "All actions" }, ...actions.map((a) => ({ value: a, label: actionLabel(a) }))];

  // ── Phones: a filter row, then entries as rows (action, actor and time, details) ──
  if (compact) {
    return (
      <div className="settings-stack">
        {head}
        <TopBarActions>
          <button
            type="button"
            className="mtb-icon-btn press"
            aria-label="Download this page as CSV"
            onClick={exportCsv}
            disabled={loading || rows.length === 0}
          >
            <Download size={20} aria-hidden="true" />
          </button>
        </TopBarActions>

        <ListGroup>
          <ListRow
            icon={Filter}
            tone="slate"
            label="Action"
            value={actionOptions.find((o) => o.value === action)?.label ?? "All actions"}
            onClick={() => setFilterOpen(true)}
          />
        </ListGroup>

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
          <div className="ui-card settings-card">
            <EmptyState
              compact
              icon={<FileClock />}
              title={action ? "No entries for this action" : "No audit entries yet"}
              description={action ? "Pick another action or show all actions." : "Role changes, removed members, team edits and password changes will appear here."}
            />
          </div>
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
            <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
          </div>
        )}

        <PickerSheet
          open={filterOpen}
          onClose={() => setFilterOpen(false)}
          title="Filter by action"
          options={actionOptions}
          value={action}
          onPick={(v) => {
            setFilterOpen(false);
            setAction(v);
            setPage(1);
          }}
        />
      </div>
    );
  }

  return (
    <div className="settings-stack">
      {head}

      <div className="ui-card settings-card">
        <div className="ui-card-header settings-toolbar">
          <Select
            className="settings-select"
            aria-label="Filter by action"
            value={action}
            onChange={(v) => { setAction(v); setPage(1); }}
            options={actionOptions}
          />
          <button type="button" className="ui-btn ui-btn--secondary" onClick={exportCsv} disabled={loading || rows.length === 0}>
            <Download size={16} aria-hidden="true" /> Download this page (CSV)
          </button>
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
          <EmptyState
            compact
            icon={<FileClock />}
            title={action ? "No entries for this action" : "No audit entries yet"}
            description={action ? "Pick another action or show all actions." : "Role changes, removed members, team edits and password changes will appear here."}
          />
        ) : (
          <div className="settings-table-scroll">
            <table className="ui-table settings-table">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Actor</th>
                  <th scope="col">Action</th>
                  <th scope="col">Details</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="settings-table-muted">
                      <time dateTime={row.createdAt}>{formatDateTime(row.createdAt)}</time>
                    </td>
                    <td className="settings-table-muted">{actorText(row)}</td>
                    <td className="settings-table-strong">{actionLabel(row.action)}</td>
                    <td className="settings-table-details">{detailsText(row.details)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!error && !loading && (
          <div className="settings-pagination">
            <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
          </div>
        )}
      </div>
    </div>
  );
}
