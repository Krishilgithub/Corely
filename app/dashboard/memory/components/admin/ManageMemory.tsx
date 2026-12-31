"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { format } from "date-fns";
import {
  Archive,
  ArchiveRestore,
  Brain,
  CheckSquare,
  EyeOff,
  FilterX,
  Loader2,
  Lock,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Search,
  Trash2,
  Eraser,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState, Pagination } from "@/components/ui/feedback";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { ListGroup, ListRow } from "@/components/ui/list-group";
import { SourceLogo } from "@/components/ui/source-logo";
import { useConfirm } from "@/components/ui/confirm";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useIsCompact, useRefreshHandler } from "@/lib/mobile";
import { UrlParamSync, initialUrlParam } from "../../../components/UrlParamSync";
import { CategoryChip, categoryMeta } from "../categories";
import { AdminMemoryDialog } from "./AdminMemoryDialog";
import { ForgetDialog } from "./ForgetDialog";
import { authorLabel, confidenceLabel, OriginIcon, sourceTitle } from "./Provenance";
import { LOW_CONFIDENCE, type AdminMemory, type AdminMemoryList, type ForgetTarget, type SourceFacet } from "./types";

const PAGE_SIZE = 25;
const DAY = 86_400_000;

const STATUS_LABEL: Record<string, string> = { active: "In force", superseded: "Superseded", archived: "Archived" };
const STATUS_TONE: Record<string, string> = { active: "ui-badge--success", superseded: "ui-badge--warning", archived: "ui-badge--neutral" };

const ADDED_OPTIONS = [
  { value: "month", label: "This month" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "older", label: "Older than 90 days" },
];

function addedRange(value: string): { from?: string; to?: string } {
  const now = Date.now();
  if (value === "month") {
    const d = new Date();
    return { from: new Date(d.getFullYear(), d.getMonth(), 1).toISOString() };
  }
  if (value === "7d") return { from: new Date(now - 7 * DAY).toISOString() };
  if (value === "30d") return { from: new Date(now - 30 * DAY).toISOString() };
  if (value === "90d") return { from: new Date(now - 90 * DAY).toISOString() };
  if (value === "older") return { to: new Date(now - 90 * DAY).toISOString() };
  return {};
}

/** Address values (?state=, ?origin=, ?added=) this view accepts; "" and "all" mean no filter. */
const STATUS_VALUES = ["all", "active", "superseded", "archived"];
const ORIGIN_VALUES = ["", "extracted", "manual"];
const ADDED_VALUES = ["", ...ADDED_OPTIONS.map((o) => o.value)];

function plural(n: number, one: string, many = `${one}s`) {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

/** Native checkbox that can show "some selected". */
function Checkbox({ checked, indeterminate, onChange, label }: { checked: boolean; indeterminate?: boolean; onChange: (v: boolean) => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!indeterminate && !checked;
  }, [indeterminate, checked]);
  return (
    <input
      ref={ref}
      type="checkbox"
      className="mm-check"
      checked={checked}
      aria-label={label}
      onChange={(e) => onChange(e.target.checked)}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

function StatusBadge({ status }: { status: string }) {
  return <span className={`ui-badge ${STATUS_TONE[status] ?? "ui-badge--neutral"}`}>{STATUS_LABEL[status] ?? status}</span>;
}

function MemoryTitle({ m }: { m: AdminMemory }) {
  if (m.redacted) {
    return (
      <span className="mm-redacted">
        <Lock size={13} aria-hidden="true" /> From a document you can&apos;t open
      </span>
    );
  }
  return <>{m.title}</>;
}

/**
 * "Manage memory" (memory:manage): everything Noviant remembers in the workspace, where it came from, and
 * tools to correct, archive, delete or forget it. Desktop: table with selection checkboxes. Phones: rows
 * that open an action sheet, and a select mode for bulk actions.
 */
export function ManageMemory() {
  const compact = useIsCompact();
  const confirm = useConfirm();

  const [data, setData] = useState<AdminMemoryList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);

  const [searchInput, setSearchInput] = useState("");
  const [q, setQ] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [category, setCategory] = useState("");
  // State, origin and added can come from the address (the Memory page's KPI tiles link here with
  // ?view=manage&state=active&origin=extracted, …). This view only mounts in the browser.
  const [status, setStatus] = useState(() => initialUrlParam("state", STATUS_VALUES, "all"));
  const [origin, setOrigin] = useState(() => initialUrlParam("origin", ORIGIN_VALUES, ""));
  const [author, setAuthor] = useState("");
  const [added, setAdded] = useState(() => initialUrlParam("added", ADDED_VALUES, ""));
  const [confidence, setConfidence] = useState("");
  const [edited, setEdited] = useState("");

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  const [busy, setBusy] = useState(false);

  const [editing, setEditing] = useState<AdminMemory | null>(null);
  const [sheet, setSheet] = useState<AdminMemory | null>(null);
  const [sourceSheet, setSourceSheet] = useState<SourceFacet | null>(null);
  const [forget, setForget] = useState<ForgetTarget | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setQ(searchInput.trim()), 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const filterKey = [q, sourceId, category, status, origin, author, added, confidence, edited].join("|");
  useEffect(() => {
    setPage(1);
    setSelected(new Set());
  }, [filterKey]);

  const requestId = useRef(0);
  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE), status });
    if (q) params.set("q", q);
    if (sourceId) params.set("sourceId", sourceId);
    if (category) params.set("category", category);
    if (origin) params.set("origin", origin);
    if (author) params.set("author", author);
    const range = addedRange(added);
    if (range.from) params.set("from", range.from);
    if (range.to) params.set("to", range.to);
    if (confidence === "low") params.set("lowConfidence", "1");
    if (edited === "edited") params.set("edited", "1");
    try {
      const res = await apiFetch<AdminMemoryList>(`/api/admin/memory?${params}`);
      if (id === requestId.current) setData(res);
    } catch (err) {
      if (id === requestId.current) setError(errorMessage(err, "Couldn't load workspace memory."));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
    // filterKey covers the filters; page changes reload too.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, page]);

  useEffect(() => {
    load();
  }, [load]);
  useRefreshHandler(() => load());

  const facets = data?.facets;
  const rows = useMemo(() => data?.memories ?? [], [data]);
  const total = data?.total ?? 0;

  const filtersActive = !!(q || sourceId || category || origin || author || added || confidence || edited || status !== "all");
  const clearFilters = () => {
    setSearchInput("");
    setQ("");
    setSourceId("");
    setCategory("");
    setStatus("all");
    setOrigin("");
    setAuthor("");
    setAdded("");
    setConfidence("");
    setEdited("");
  };

  // ── Selection ──────────────────────────────────────────────
  const pageIds = rows.map((r) => r.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const someOnPage = pageIds.some((id) => selected.has(id));
  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const togglePage = (on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of pageIds) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const clearSelection = () => {
    setSelected(new Set());
    setSelectMode(false);
  };

  // ── Actions ────────────────────────────────────────────────
  const afterChange = (removedIds: string[] = []) => {
    if (removedIds.length && removedIds.length >= rows.length && page > 1) setPage(page - 1);
    else load();
  };

  const setStatusOf = async (m: AdminMemory, next: "archived" | "active") => {
    setSheet(null);
    try {
      await apiFetch(`/api/admin/memory/${encodeURIComponent(m.id)}`, { method: "PATCH", json: { status: next } });
      toast.success(next === "archived" ? "Archived" : "Back in force", {
        description: next === "archived" ? "Noviant no longer uses this memory in answers." : "Noviant uses this memory in answers again.",
      });
      afterChange();
    } catch (err) {
      toast.error("Couldn't change this memory", { description: errorMessage(err) });
    }
  };

  const deleteOne = async (m: AdminMemory) => {
    setSheet(null);
    setEditing(null);
    const ok = await confirm({
      title: "Delete this memory?",
      description: m.redacted
        ? "This memory comes from a document you can't open. It is removed for everyone and Noviant stops using it. This can't be undone."
        : `"${m.title}" is removed for everyone in your workspace and Noviant stops using it. This can't be undone.`,
      confirmLabel: "Delete memory",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/admin/memory/${encodeURIComponent(m.id)}`, { method: "DELETE" });
      toast.success("Memory deleted", {
        description: m.origin === "extracted" ? "If the document changes, Noviant may learn it again. Archive it, or stop learning from the document, to prevent that." : undefined,
      });
      toggle(m.id, false);
      afterChange([m.id]);
    } catch (err) {
      toast.error("Couldn't delete this memory", { description: errorMessage(err) });
    }
  };

  const bulk = async (action: "archive" | "restore" | "delete") => {
    const ids = [...selected];
    if (!ids.length) return;
    if (action === "delete") {
      const ok = await confirm({
        title: `Delete ${plural(ids.length, "memory", "memories")}?`,
        description: "They are removed for everyone in your workspace and Noviant stops using them. This can't be undone.",
        confirmLabel: "Delete",
        tone: "danger",
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const res = await apiFetch<{ count: number; skipped: number }>("/api/admin/memory/bulk", { method: "POST", json: { action, ids } });
      const verb = action === "delete" ? "Deleted" : action === "archive" ? "Archived" : "Restored";
      toast.success(`${verb} ${plural(res.count, "memory", "memories")}`, {
        description: res.skipped ? `${plural(res.skipped, "memory was", "memories were")} skipped (no longer available to you).` : undefined,
      });
      clearSelection();
      afterChange(action === "delete" ? ids : []);
    } catch (err) {
      toast.error("Couldn't finish that", { description: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const setLearning = async (s: SourceFacet, enabled: boolean) => {
    setSourceSheet(null);
    try {
      await apiFetch("/api/admin/memory/extraction", { method: "PUT", json: { sourceId: s.id, enabled } });
      toast.success(enabled ? `Learning from ${sourceTitle(s)} again` : `Stopped learning from ${sourceTitle(s)}`, {
        description: enabled ? "New and changed documents are read from now on." : "What Noviant already remembers stays until you forget it.",
      });
      load();
    } catch (err) {
      toast.error("Couldn't change this source", { description: errorMessage(err) });
    }
  };

  const openRow = (m: AdminMemory) => {
    if (compact && selectMode) toggle(m.id, !selected.has(m.id));
    else if (compact) setSheet(m);
    else setEditing(m);
  };

  // ── Filter options ─────────────────────────────────────────
  const filters = [
    {
      id: "source",
      label: "Source",
      options: (facets?.sources ?? []).map((s) => ({ value: s.id, label: `${sourceTitle(s)} (${s.count})` })),
      value: sourceId,
      onChange: setSourceId,
    },
    {
      id: "category",
      label: "Category",
      options: Object.entries(facets?.byCategory ?? {}).map(([c, n]) => ({ value: c, label: `${categoryMeta(c).label} (${n})` })),
      value: category,
      onChange: setCategory,
    },
    {
      id: "status",
      label: "Status",
      options: ["active", "superseded", "archived"].map((s) => ({ value: s, label: `${STATUS_LABEL[s]} (${facets?.byStatus[s] ?? 0})` })),
      value: status,
      onChange: setStatus,
      emptyValue: "all",
    },
    {
      id: "origin",
      label: "Origin",
      options: [
        { value: "extracted", label: `Extracted by Noviant (${facets?.extracted ?? 0})` },
        { value: "manual", label: `Added by people (${facets?.manual ?? 0})` },
      ],
      value: origin,
      onChange: setOrigin,
    },
    {
      id: "author",
      label: "Author",
      options: [{ value: "corely", label: "Noviant" }, ...(facets?.authors ?? []).map((a) => ({ value: a.id, label: `${a.name} (${a.count})` }))],
      value: author,
      onChange: setAuthor,
    },
    { id: "added", label: "Added", options: ADDED_OPTIONS, value: added, onChange: setAdded },
    {
      id: "confidence",
      label: "Confidence",
      options: [{ value: "low", label: `Below ${Math.round(LOW_CONFIDENCE * 100)}% (${facets?.lowConfidence ?? 0})` }],
      value: confidence,
      onChange: setConfidence,
    },
    { id: "edited", label: "Corrected", options: [{ value: "edited", label: `Corrected by people (${facets?.edited ?? 0})` }], value: edited, onChange: setEdited },
  ];

  const firstLoad = loading && !data;
  const nothingAtAll = !!facets && facets.total === 0 && !filtersActive;
  const selCount = selected.size;

  return (
    <div className="mm">
      {/* "state", not "status": the timeline view uses ?status= with another default. */}
      <UrlParamSync name="state" value={status} onChange={setStatus} values={STATUS_VALUES} defaultValue="all" />
      <UrlParamSync name="origin" value={origin} onChange={setOrigin} values={ORIGIN_VALUES} defaultValue="" />
      <UrlParamSync name="added" value={added} onChange={setAdded} values={ADDED_VALUES} defaultValue="" />
      <section className="mm-explainer" aria-labelledby="mm-explainer-title">
        <span className="ui-icon-well ui-icon-well--accent" aria-hidden="true"><Brain /></span>
        <div className="mm-explainer__text">
          <h2 id="mm-explainer-title" className="type-heading">What Noviant remembers</h2>
          <p className="type-body">
            Noviant extracts decisions, facts, risks and commitments from connected tools. Corrections you make here are never overwritten.
          </p>
          {facets && (
            <ul className="mm-explainer__notes">
              <li>
                {plural(facets.total, "memory", "memories")} · {facets.extracted.toLocaleString()} extracted · {facets.manual.toLocaleString()} added by people
                {facets.edited ? ` · ${facets.edited.toLocaleString()} corrected` : ""}
              </li>
              {facets.hiddenPrivate > 0 && (
                <li>
                  <Lock size={13} aria-hidden="true" /> {plural(facets.hiddenPrivate, "private memory", "private memories")} hidden. Only the people who saved them can see or delete them.
                </li>
              )}
              {facets.redacted > 0 && (
                <li>
                  <EyeOff size={13} aria-hidden="true" /> {plural(facets.redacted, "memory comes", "memories come")} from documents you can&apos;t open. They&apos;re listed without their text; you can still archive or delete them.
                </li>
              )}
            </ul>
          )}
        </div>
      </section>

      {facets && (facets.sources.length > 0 || facets.manual > 0) && (
        <section className="mm-sources-wrap" aria-labelledby="mm-sources-title">
          <h2 id="mm-sources-title" className="mm-section-title">Where memories come from</h2>
          <ul className="mm-sources">
            {facets.sources.map((s) => (
              <li key={s.id} className={`mm-source${sourceId === s.id ? " mm-source--on" : ""}`}>
                <button type="button" className="mm-source__main" aria-pressed={sourceId === s.id} onClick={() => setSourceId(sourceId === s.id ? "" : s.id)}>
                  <SourceLogo type={s.type} size={18} tileSize={32} />
                  <span className="mm-source__text">
                    <span className="mm-source__name">{sourceTitle(s)}</span>
                    <span className="mm-source__count">
                      {plural(s.count, "memory", "memories")}
                      {s.extractionOff ? " · learning paused" : s.offDocuments ? ` · ${plural(s.offDocuments, "document")} ignored` : ""}
                    </span>
                  </span>
                </button>
                <button type="button" className="ui-icon-btn ui-icon-btn--sm" aria-label={`Actions for ${sourceTitle(s)}`} onClick={() => setSourceSheet(s)}>
                  <MoreHorizontal size={16} />
                </button>
              </li>
            ))}
            {facets.manual > 0 && (
              <li className={`mm-source${origin === "manual" ? " mm-source--on" : ""}`}>
                <button type="button" className="mm-source__main" aria-pressed={origin === "manual"} onClick={() => setOrigin(origin === "manual" ? "" : "manual")}>
                  <span className="mm-source__people" aria-hidden="true"><Users size={16} /></span>
                  <span className="mm-source__text">
                    <span className="mm-source__name">Added by people</span>
                    <span className="mm-source__count">{plural(facets.manual, "memory", "memories")}</span>
                  </span>
                </button>
              </li>
            )}
          </ul>
        </section>
      )}

      <div className="mm-toolbar">
        <FilterToolbar
          search={{ value: searchInput, onChange: setSearchInput, placeholder: "Search what Noviant remembers" }}
          filters={filters}
          onClearAll={clearFilters}
          actions={
            compact && rows.length > 0 ? (
              <button
                type="button"
                className="ui-btn ui-btn--secondary ui-btn--sm"
                aria-pressed={selectMode}
                onClick={() => (selectMode ? clearSelection() : setSelectMode(true))}
              >
                {selectMode ? <X /> : <CheckSquare />} {selectMode ? "Done" : "Select"}
              </button>
            ) : undefined
          }
        />
      </div>

      {selCount > 0 && (
        <div className="mm-bulkbar" role="region" aria-label="Bulk actions" aria-live="polite">
          <span className="mm-bulkbar__count">{selCount.toLocaleString()} selected</span>
          <div className="mm-bulkbar__actions">
            <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" disabled={busy} onClick={() => bulk("archive")}>
              <Archive /> Archive
            </button>
            <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" disabled={busy} onClick={() => bulk("restore")}>
              <ArchiveRestore /> Restore
            </button>
            <button type="button" className="ui-btn ui-btn--danger-solid ui-btn--sm" disabled={busy} onClick={() => bulk("delete")}>
              {busy ? <Loader2 className="animate-spin" /> : <Trash2 />} Delete
            </button>
            {!compact && (
              <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" disabled={busy} onClick={clearSelection}>
                Clear
              </button>
            )}
          </div>
        </div>
      )}

      <section className="ui-table-wrap mm-list" aria-label="Workspace memory" aria-busy={loading}>
        {error && !firstLoad ? (
          <ErrorState title="Couldn't load memory" message={error} onRetry={load} />
        ) : firstLoad ? (
          <div className="mem-skeleton-list" aria-label="Loading memory">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="mem-skeleton-row">
                <div className="ui-skeleton mem-skel-icon" />
                <div className="mem-skeleton-lines">
                  <div className="ui-skeleton mem-skel-line mem-skel-line--title" />
                  <div className="ui-skeleton mem-skel-line" />
                </div>
                <div className="ui-skeleton mem-skel-pill" />
              </div>
            ))}
          </div>
        ) : nothingAtAll ? (
          <EmptyState
            icon={<Brain />}
            title="Noviant doesn't remember anything yet"
            description="When you connect tools, Noviant reads new and changed documents and keeps the decisions, facts, risks and commitments it finds. They appear here for you to review, correct or delete. People can also add memories by hand."
            action={
              <Link href="/dashboard/sources" className="ui-btn ui-btn--secondary">
                Connect a tool
              </Link>
            }
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<Search />}
            title="No memories match"
            description="Try another search or filter."
            action={
              <button type="button" className="ui-btn ui-btn--secondary" onClick={clearFilters}>
                <FilterX /> Clear filters
              </button>
            }
          />
        ) : compact ? (
          <ul className={`mm-rows${loading ? " mm-busy" : ""}`}>
            {rows.map((m) => (
              <li key={m.id} className={`mm-row${selected.has(m.id) ? " mm-row--selected" : ""}`}>
                {selectMode && <Checkbox checked={selected.has(m.id)} onChange={(v) => toggle(m.id, v)} label={`Select ${m.title ?? "memory"}`} />}
                <button type="button" className="mm-row__main press" onClick={() => openRow(m)} aria-haspopup={selectMode ? undefined : "dialog"}>
                  <OriginIcon memory={m} size={36} />
                  <span className="mm-row__text">
                    <span className="mm-row__title"><MemoryTitle m={m} /></span>
                    {m.content && <span className="mm-row__preview">{m.content}</span>}
                    <span className="mm-row__meta">
                      <CategoryChip category={m.category} />
                      {m.status !== "active" && <StatusBadge status={m.status} />}
                      {m.editedAt && <span className="ui-badge ui-badge--info">Corrected</span>}
                      <span className="mm-row__origin">{m.source ? sourceTitle(m.source) : authorLabel(m)}</span>
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <table className={`ui-table mm-table${loading ? " mm-busy" : ""}`}>
            <thead>
              <tr>
                <th scope="col" className="mm-col-check">
                  <Checkbox checked={allOnPage} indeterminate={someOnPage} onChange={togglePage} label="Select every memory on this page" />
                </th>
                <th scope="col">Memory</th>
                <th scope="col">From</th>
                <th scope="col">Status</th>
                <th scope="col" className="mm-col-num">Confidence</th>
                <th scope="col">Author</th>
                <th scope="col">Added</th>
                <th scope="col" className="mm-col-actions"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => {
                const conf = confidenceLabel(m.confidence);
                return (
                  <tr key={m.id} className={selected.has(m.id) ? "mm-tr--selected" : undefined}>
                    <td className="mm-col-check">
                      <Checkbox checked={selected.has(m.id)} onChange={(v) => toggle(m.id, v)} label={`Select ${m.title ?? "memory from a document you can't open"}`} />
                    </td>
                    <td className="mm-td-memory">
                      <button type="button" className="mm-open" onClick={() => setEditing(m)} aria-haspopup="dialog">
                        <span className="mm-open__title"><MemoryTitle m={m} /></span>
                        {m.content && <span className="mm-open__preview">{m.content}</span>}
                        <span className="mm-open__meta">
                          <CategoryChip category={m.category} />
                          {m.visibility === "private" && <span className="ui-badge ui-badge--neutral"><Lock size={11} aria-hidden="true" /> Only you</span>}
                          {m.project && <span className="mm-open__project">{m.project.name}</span>}
                        </span>
                      </button>
                    </td>
                    <td className="mm-td-from">
                      <span className="mm-from">
                        <OriginIcon memory={m} size={24} />
                        <span className="mm-from__text">
                          <span className="mm-from__name">{m.source ? sourceTitle(m.source) : "Added by hand"}</span>
                          {m.document && (
                            m.document.title ? (
                              m.document.url ? (
                                <a className="mm-from__doc mm-link" href={m.document.url} target="_blank" rel="noopener noreferrer">{m.document.title}</a>
                              ) : (
                                <span className="mm-from__doc">{m.document.title}</span>
                              )
                            ) : (
                              <span className="mm-from__doc mm-muted">Document hidden</span>
                            )
                          )}
                        </span>
                      </span>
                    </td>
                    <td><StatusBadge status={m.status} /></td>
                    <td className="mm-col-num">
                      {conf && m.origin === "extracted" ? (
                        <span className={m.confidence! < LOW_CONFIDENCE ? "mm-low" : undefined}>{conf}</span>
                      ) : (
                        <span className="mm-muted">–</span>
                      )}
                    </td>
                    <td className="mm-td-author">
                      <span className="mm-author">{authorLabel(m)}</span>
                      {m.editedAt && (
                        <span className="mm-edited">Edited by {m.editedBy?.name ?? "someone"} · {format(new Date(m.editedAt), "d MMM")}</span>
                      )}
                    </td>
                    <td className="mm-td-date">
                      <time dateTime={m.createdAt}>{format(new Date(m.createdAt), "d MMM yyyy")}</time>
                    </td>
                    <td className="mm-col-actions">
                      {!m.redacted && (
                        <button type="button" className="ui-icon-btn ui-icon-btn--sm" aria-label={`Edit: ${m.title}`} onClick={() => setEditing(m)}>
                          <Pencil size={14} />
                        </button>
                      )}
                      {m.status === "archived" ? (
                        <button type="button" className="ui-icon-btn ui-icon-btn--sm" aria-label={`Restore: ${m.title ?? "memory"}`} onClick={() => setStatusOf(m, "active")}>
                          <ArchiveRestore size={14} />
                        </button>
                      ) : (
                        <button type="button" className="ui-icon-btn ui-icon-btn--sm" aria-label={`Archive: ${m.title ?? "memory"}`} onClick={() => setStatusOf(m, "archived")}>
                          <Archive size={14} />
                        </button>
                      )}
                      <button type="button" className="ui-icon-btn ui-icon-btn--sm mm-danger" aria-label={`Delete: ${m.title ?? "memory"}`} onClick={() => deleteOne(m)}>
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {!error && total > 0 && <Pagination className="mem-pagination" page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} noun="memories" />}
      </section>

      {/* Phones: one memory's actions. */}
      <Dialog open={!!sheet} onClose={() => setSheet(null)} size="sm" title={sheet ? (sheet.title ?? "From a document you can't open") : ""} description={sheet ? `${categoryMeta(sheet.category).label} · ${STATUS_LABEL[sheet.status] ?? sheet.status}` : undefined}>
        {sheet && (
          <ListGroup>
            <ListRow
              icon={Pencil}
              tone="blue"
              label={sheet.redacted ? "Details" : "Edit"}
              hint={sheet.redacted ? "Where it came from" : "Title, details, category, status, project"}
              onClick={() => {
                const m = sheet;
                setSheet(null);
                setEditing(m);
              }}
            />
            {sheet.status === "archived" ? (
              <ListRow icon={ArchiveRestore} tone="green" label="Restore" hint="Noviant uses it again" onClick={() => setStatusOf(sheet, "active")} />
            ) : (
              <ListRow icon={Archive} tone="slate" label="Archive" hint="Keep it, but stop using it" onClick={() => setStatusOf(sheet, "archived")} />
            )}
            {sheet.origin === "extracted" && sheet.document && (
              <ListRow
                icon={Eraser}
                tone="amber"
                label="Forget this document"
                hint="Everything Noviant learned from it"
                onClick={() => {
                  const m = sheet;
                  setSheet(null);
                  setForget({ kind: "document", id: m.document!.id, name: m.document!.title, type: m.source?.type ?? null, extractionOff: m.document!.extractionOff });
                }}
              />
            )}
            <ListRow icon={Trash2} tone="red" label="Delete" destructive chevron={false} onClick={() => deleteOne(sheet)} />
          </ListGroup>
        )}
      </Dialog>

      {/* A source's actions (both layouts). */}
      <Dialog open={!!sourceSheet} onClose={() => setSourceSheet(null)} size="sm" title={sourceSheet ? sourceTitle(sourceSheet) : ""} description={sourceSheet ? plural(sourceSheet.count, "memory", "memories") : undefined}>
        {sourceSheet && (
          <ListGroup>
            <ListRow
              icon={Search}
              tone="blue"
              label="Show its memories"
              onClick={() => {
                setSourceId(sourceSheet.id);
                setSourceSheet(null);
              }}
            />
            {sourceSheet.extractionOff ? (
              <ListRow icon={Play} tone="green" label="Resume learning" hint="Read new and changed documents again" onClick={() => setLearning(sourceSheet, true)} />
            ) : (
              <ListRow icon={Pause} tone="slate" label="Stop learning" hint="Keep what it remembers, read nothing new" onClick={() => setLearning(sourceSheet, false)} />
            )}
            <ListRow
              icon={Eraser}
              tone="red"
              destructive
              label="Forget everything learned from it…"
              onClick={() => {
                const s = sourceSheet;
                setSourceSheet(null);
                setForget({ kind: "source", id: s.id, name: sourceTitle(s), type: s.type, count: s.count, extractionOff: s.extractionOff });
              }}
            />
          </ListGroup>
        )}
      </Dialog>

      <AdminMemoryDialog
        memory={editing}
        projects={facets?.projects ?? []}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          load();
        }}
        onDelete={deleteOne}
        onForget={(t) => {
          setEditing(null);
          setForget(t);
        }}
      />

      <ForgetDialog
        target={forget}
        onClose={() => setForget(null)}
        onDone={() => {
          setForget(null);
          clearSelection();
          load();
        }}
      />
    </div>
  );
}
