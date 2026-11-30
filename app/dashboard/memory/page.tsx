"use client";

import { Fragment, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { format, isToday, isYesterday } from "date-fns";
import { Brain, Download, FilterX, History, Loader2, Lock, Pencil, Plus, Search, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { AnimatedTabs } from "@/components/ui/animated-tabs";
import { ErrorState, Pagination } from "@/components/ui/feedback";
import { useConfirm } from "@/components/ui/confirm";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { TopBarActions } from "../components/mobile/TopBarActions";
import { UrlParamSync } from "../components/UrlParamSync";
import { useAuth } from "../../lib/auth-context";
import { MemoryStatsGrid } from "./components/MemoryStatsGrid";
import { MemoryRightSidebar } from "./components/MemoryRightSidebar";
import { MemoryFormDialog } from "./components/MemoryFormDialog";
import { MemoryDetailDialog } from "./components/MemoryDetailDialog";
import { MemoryOrigin, MemoryOriginIcon, memoryOriginLabel } from "./components/MemoryOrigin";
import { DeepLink } from "./components/DeepLink";
import { ManageMemory } from "./components/admin/ManageMemory";
import { CATEGORY_ORDER, CategoryChip, categoryMeta } from "./components/categories";
import type { MemoryItem, MemoryListResponse, SourceChartData } from "./types";
import "./memory.css";

const PAGE_SIZE = 25;
const EXPORT_PAGE = 100;
// Categories that always get a tab, even with no entries yet.
const BASE_TABS = ["decision", "discussion", "knowledge", "insight"];
// Address values: ?view= (always), and the timeline's ?category= ?status= ?source= (Manage memory
// uses its own names: ?state= ?origin= ?added=).
const VIEWS = ["timeline", "manage"] as const;
const CATEGORY_VALUES = ["all", ...CATEGORY_ORDER];
const STATUS_VALUES = ["active", "superseded", "archived", "all"];
const MANAGE_PARAMS = ["state", "origin", "added"];

function dayLabel(iso: string) {
  const d = new Date(iso);
  if (isToday(d)) return `Today · ${format(d, "d MMM yyyy")}`;
  if (isYesterday(d)) return `Yesterday · ${format(d, "d MMM yyyy")}`;
  return format(d, "EEEE, d MMM yyyy");
}

function csvCell(value: string) {
  return `"${value.replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;
}

/** "Superseded" and "Only you" markers next to the category. */
function MemoryFlags({ item }: { item: MemoryItem }) {
  return (
    <>
      {item.status !== "active" && <span className="ui-badge ui-badge--warning">{item.status === "superseded" ? "Superseded" : "Archived"}</span>}
      {item.visibility === "private" && (
        <span className="ui-badge ui-badge--neutral" title="Only you can see this">
          <Lock size={11} aria-hidden="true" /> Only you
        </span>
      )}
    </>
  );
}

export default function MemoryPage() {
  const { hasPermission, isLoading: authLoading } = useAuth();
  const canWrite = hasPermission("memory:write");
  // Admins (memory:manage) get a second view: everything Corely remembers, with correction tools.
  const canManage = hasPermission("memory:manage");
  // ?view=manage opens it (UrlParamSync below keeps the address and the tab in step).
  const [view, setView] = useState<"timeline" | "manage">("timeline");
  const switchView = (next: "timeline" | "manage") => {
    if (next === "timeline") {
      // Manage memory's filters start fresh next time.
      const url = new URL(window.location.href);
      MANAGE_PARAMS.forEach((p) => url.searchParams.delete(p));
      window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    }
    setView(next);
  };
  const managing = canManage && view === "manage";
  const confirm = useConfirm();

  const [data, setData] = useState<MemoryListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [page, setPage] = useState(1);
  const [category, setCategory] = useState("all");
  const [source, setSource] = useState("all");
  // "active" (in force) is the default view; superseded decisions are history.
  const [status, setStatus] = useState("active");
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<MemoryItem | null>(null);
  const [selected, setSelected] = useState<MemoryItem | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  // Search waits for a pause in typing before it asks the server.
  useEffect(() => {
    const t = setTimeout(() => setQuery(searchInput.trim()), 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Any filter change starts again from the first page.
  useEffect(() => { setPage(1); }, [category, source, query, status]);

  const buildParams = useCallback(
    (limit: number, offset: number) => {
      const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
      if (category !== "all") params.set("category", category);
      if (source !== "all") params.set("source", source);
      if (query) params.set("q", query);
      if (status !== "active") params.set("status", status);
      return params;
    },
    [category, source, query, status]
  );

  // Only the newest request may update the list, so a slow earlier one can't overwrite it.
  const requestId = useRef(0);
  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<MemoryListResponse>(`/api/memory?${buildParams(PAGE_SIZE, (page - 1) * PAGE_SIZE)}`);
      if (id === requestId.current) setData(res);
    } catch (err) {
      if (id === requestId.current) setError(errorMessage(err, "Couldn't load your workspace memory."));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [buildParams, page]);

  // The manage view loads its own list (/api/admin/memory).
  useEffect(() => { if (!managing) load(); }, [load, managing]);

  // Pull to refresh on phones re-reads the list.
  useRefreshHandler(() => (managing ? undefined : load()));

  const stats = data?.stats ?? null;
  const items = useMemo(() => data?.memories ?? [], [data]);
  const total = data?.total ?? 0;

  // Rows on this page, grouped by the day they were saved.
  const groups = useMemo(() => {
    const map = new Map<string, MemoryItem[]>();
    for (const item of items) {
      const key = dayLabel(item.createdAt);
      map.set(key, [...(map.get(key) ?? []), item]);
    }
    return Array.from(map.entries());
  }, [items]);

  const tabs = useMemo(() => {
    const values = CATEGORY_ORDER.filter((c) => BASE_TABS.includes(c) || (stats?.byCategory[c] ?? 0) > 0);
    return [
      { value: "all", label: "All", count: stats?.total ?? 0 },
      ...values.map((c) => ({ value: c, label: categoryMeta(c).plural, count: stats?.byCategory[c] ?? 0 })),
    ];
  }, [stats]);

  const sourceOptions = useMemo(
    () => (stats?.bySource ?? []).map((s) => ({ value: s.name, label: `${s.name} (${s.count})` })),
    [stats]
  );

  // Donut: the four biggest origins, the rest grouped as "Other".
  const sourceChartData = useMemo<SourceChartData[]>(() => {
    const list = stats?.bySource ?? [];
    const top = list.slice(0, 4);
    const rest = list.slice(4).reduce((n, s) => n + s.count, 0);
    const slices = rest > 0 ? [...top, { name: "Other", count: rest }] : top;
    const sum = slices.reduce((n, s) => n + s.count, 0);
    const circ = 2 * Math.PI * 40;
    let cumulative = 0;
    return slices.map((s, i) => {
      const pct = sum > 0 ? s.count / sum : 0;
      const slice = {
        name: s.name,
        count: s.count,
        color: `var(--mem-chart-${(i % 5) + 1})`,
        dash: `${pct * circ} ${circ - pct * circ}`,
        offset: -cumulative * circ,
      };
      cumulative += pct;
      return slice;
    });
  }, [stats]);

  const filtersActive = category !== "all" || source !== "all" || query !== "" || status !== "active";
  const clearFilters = () => {
    setCategory("all");
    setSource("all");
    setStatus("active");
    setSearchInput("");
    setQuery("");
  };

  const openAdd = () => {
    setEditing(null);
    setFormOpen(true);
  };

  // Create sheet deep link (?new=1): open "Add to memory" once we know the person may write.
  const [wantNew, setWantNew] = useState(false);
  const onDeepLink = useCallback(() => setWantNew(true), []);
  useEffect(() => {
    if (!wantNew || authLoading) return;
    setWantNew(false);
    if (canWrite) {
      setEditing(null);
      setFormOpen(true);
    } else {
      toast.error("You can't add to memory", { description: "Saving memory needs the “Edit memory” permission. Ask a workspace admin." });
    }
  }, [wantNew, authLoading, canWrite]);

  // Opens one memory by id (decision history links, digest links: /dashboard/memory?memory=<id>).
  const openById = useCallback(async (id: string) => {
    try {
      const res = await apiFetch<MemoryListResponse>(`/api/memory?id=${encodeURIComponent(id)}&status=all&limit=1`);
      if (res.memories[0]) setSelected(res.memories[0]);
      else toast.error("That memory isn't available", { description: "It was deleted, or it comes from a document you can't open." });
    } catch (err) {
      toast.error("Couldn't open that memory", { description: errorMessage(err) });
    }
  }, []);

  useEffect(() => {
    const url = new URL(window.location.href);
    const id = url.searchParams.get("memory");
    if (!id) return;
    url.searchParams.delete("memory");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    void openById(id);
  }, [openById]);

  const handleRestore = async (item: MemoryItem) => {
    try {
      await apiFetch(`/api/memory?id=${encodeURIComponent(item.id)}`, { method: "PATCH", json: { status: "active" } });
      toast.success("Back in force", { description: "Corely uses this memory in answers again." });
      setSelected(null);
      load();
    } catch (err) {
      toast.error("Couldn't change this memory", { description: errorMessage(err) });
    }
  };

  const openEdit = (item: MemoryItem) => {
    setSelected(null);
    setEditing(item);
    setFormOpen(true);
  };

  const handleDelete = async (item: MemoryItem) => {
    setSelected(null);
    const ok = await confirm({
      title: "Delete this memory?",
      description: `"${item.title}" is removed for everyone in your workspace, and Corely stops using it in answers. This can't be undone.`,
      confirmLabel: "Delete memory",
      tone: "danger",
    });
    if (!ok) return;
    setDeletingId(item.id);
    try {
      await apiFetch(`/api/memory?id=${encodeURIComponent(item.id)}`, { method: "DELETE" });
      toast.success("Memory deleted");
      // Step back a page when the last row of a page goes.
      if (items.length === 1 && page > 1) setPage(page - 1);
      else load();
    } catch (err) {
      toast.error("Couldn't delete this memory", { description: errorMessage(err) });
    } finally {
      setDeletingId(null);
    }
  };

  // Exports everything that matches the current filters, a page at a time.
  const handleExportCSV = async () => {
    setExporting(true);
    try {
      const rows: MemoryItem[] = [];
      for (let offset = 0; ; offset += EXPORT_PAGE) {
        const res = await apiFetch<MemoryListResponse>(`/api/memory?${buildParams(EXPORT_PAGE, offset)}`);
        rows.push(...res.memories);
        if (res.memories.length < EXPORT_PAGE || rows.length >= res.total) break;
      }
      const header = ["ID", "Title", "Category", "Status", "Topic", "From", "Project", "Document", "Saved at", "Tags", "Details"];
      const lines = rows.map((m) =>
        [
          m.id,
          csvCell(m.title),
          m.category,
          m.status,
          csvCell(m.topic ?? ""),
          csvCell(m.sourceName),
          csvCell(m.project?.name ?? ""),
          csvCell(m.sourceDocument?.title ?? ""),
          new Date(m.createdAt).toISOString(),
          csvCell(m.badges.join("; ")),
          csvCell(m.content),
        ].join(",")
      );
      const blob = new Blob([[header.join(","), ...lines].join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "corely-memory.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.success(`Exported ${rows.length.toLocaleString()} ${rows.length === 1 ? "memory" : "memories"}`);
    } catch (err) {
      toast.error("Couldn't export memory", { description: errorMessage(err) });
    } finally {
      setExporting(false);
    }
  };

  const firstLoad = loading && !data;

  return (
    <main className="db-content">
      <div className="mem-container">
        <PageHeader
          eyebrow="Knowledge"
          title="Memory"
          subtitle={
            managing
              ? "Review everything Corely remembers in this workspace: where it came from, and correct, archive or delete it."
              : "Decisions, facts, risks and commitments your organization saved or Corely found in your documents. Ask Corely uses what is in force."
          }
          actions={
            managing ? undefined : <>
              <button
                type="button"
                className="ui-btn ui-btn--secondary mem-hide-compact"
                onClick={handleExportCSV}
                disabled={exporting || !data || total === 0}
              >
                {exporting ? <Loader2 className="animate-spin" /> : <Download />}
                <span>Export CSV</span>
              </button>
              {canWrite && (
                <button type="button" className="ui-btn ui-btn--primary mem-add-btn" onClick={openAdd}>
                  <Plus />
                  <span>Add to memory</span>
                </button>
              )}
            </>
          }
        >
          {canManage && (
            <AnimatedTabs
              label="Memory view"
              className="mm-view-switch"
              items={[
                { value: "timeline", label: "Timeline", icon: <History aria-hidden="true" /> },
                { value: "manage", label: "Manage memory", icon: <ShieldCheck aria-hidden="true" /> },
              ]}
              value={view}
              onChange={switchView}
            />
          )}
        </PageHeader>

        {managing ? (
          <ManageMemory />
        ) : (
        <>
        {/* Phones: Export CSV sits in the top bar. */}
        <TopBarActions>
          <button
            type="button"
            className="mtb-icon-btn press"
            onClick={handleExportCSV}
            disabled={exporting || !data || total === 0}
            aria-label="Export CSV"
          >
            {exporting ? <Loader2 size={20} className="animate-spin" /> : <Download size={20} />}
          </button>
        </TopBarActions>

        <MemoryStatsGrid
          stats={stats}
          loading={firstLoad}
          links={{
            total: "/dashboard/memory",
            decisions: "/dashboard/memory?category=decision",
            // Only Manage memory (memory:manage) filters by when a memory was added and where it came from.
            addedThisMonth: canManage ? "/dashboard/memory?view=manage&state=active&added=month" : undefined,
            extracted: canManage ? "/dashboard/memory?view=manage&state=active&origin=extracted" : undefined,
          }}
        />

        <div className="mem-main-grid">
          <div className="mem-left-column">
            {/* Phones: search on top, then one sideways-scrolling row of category chips with "From" pinned at the end. */}
            <div className="mem-filters">
            <SegmentedControl
              label="Memory category"
              className="mem-tabs-list"
              segments={tabs}
              value={category}
              onChange={setCategory}
            />

            <FilterToolbar
              search={{ value: searchInput, onChange: setSearchInput, placeholder: "Search memory" }}
              filters={[
                {
                  id: "status",
                  label: "Status",
                  options: [
                    { value: "superseded", label: "Superseded decisions" },
                    { value: "archived", label: "Archived" },
                    { value: "all", label: "Everything" },
                  ],
                  value: status,
                  onChange: setStatus,
                  emptyValue: "active",
                },
                {
                  id: "source",
                  label: "From",
                  options: sourceOptions,
                  value: source,
                  onChange: setSource,
                  emptyValue: "all",
                },
              ]}
            />
            </div>

            <section className="ui-table-wrap mem-timeline-list" aria-labelledby="mem-list-title" aria-busy={loading}>
              <div className="mem-table-card-header">
                <h2 id="mem-list-title" className="type-heading">Memory timeline</h2>
                <p className="type-caption">Newest first. Select an entry to read it in full.</p>
              </div>

              {error && !firstLoad ? (
                <ErrorState
                  title="Couldn't load memory"
                  message={error}
                  onRetry={load}
                />
              ) : firstLoad ? (
                <div className="mem-skeleton-list" aria-label="Loading memory">
                  {Array.from({ length: 5 }).map((_, i) => (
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
              ) : items.length === 0 ? (
                filtersActive ? (
                  <EmptyState
                    icon={<Search />}
                    title="No memory matches"
                    description="Try another search, category or origin."
                    action={
                      <button type="button" className="ui-btn ui-btn--secondary" onClick={clearFilters}>
                        <FilterX /> Clear filters
                      </button>
                    }
                  />
                ) : (
                  <EmptyState
                    icon={<Brain />}
                    title="No memory saved yet"
                    description="Save decisions and facts your team should remember, or link sources to a project so Corely can pull out its decisions, risks and milestones."
                    action={
                      <div className="mem-empty-actions">
                        {canWrite && (
                          <button type="button" className="ui-btn ui-btn--primary" onClick={openAdd}>
                            <Plus /> Add to memory
                          </button>
                        )}
                        <Link href="/dashboard/projects" className="ui-btn ui-btn--secondary">
                          Go to projects
                        </Link>
                      </div>
                    }
                  />
                )
              ) : (
                <>
                <ul className={`mem-m-list${loading ? " mem-m-list--busy" : ""}`} aria-label="Memory timeline">
                  {groups.map(([day, list]) => (
                    <li key={day} className="mem-m-day">
                      <h3 className="mem-m-day__title">{day}</h3>
                      <ul className="mem-m-day__rows">
                        {list.map((item) => {
                          return (
                            <li key={item.id}>
                              <button type="button" className="mem-m-row press" onClick={() => setSelected(item)}>
                                <MemoryOriginIcon item={item} size={36} />
                                <span className="mem-m-row__text">
                                  <span className="mem-m-row__top">
                                    <span className="mem-m-row__title">{item.title}</span>
                                    <time className="mem-m-row__time" dateTime={item.createdAt}>
                                      {format(new Date(item.createdAt), "HH:mm")}
                                    </time>
                                  </span>
                                  <span className="mem-m-row__preview">{item.content}</span>
                                  <span className="mem-m-row__meta">
                                    <CategoryChip category={item.category} />
                                    <MemoryFlags item={item} />
                                    <span className="mem-m-row__origin">{memoryOriginLabel(item)}</span>
                                  </span>
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </li>
                  ))}
                </ul>
                <table className={`ui-table mem-data-table${loading ? " mem-data-table--busy" : ""}`}>
                  <thead>
                    <tr>
                      <th scope="col">Memory</th>
                      <th scope="col" className="mem-col-category">Category</th>
                      <th scope="col" className="mem-col-source">From</th>
                      <th scope="col" className="mem-col-time">Time</th>
                      {canWrite && <th scope="col" className="mem-col-actions"><span className="sr-only">Actions</span></th>}
                    </tr>
                  </thead>
                  <tbody>
                    {groups.map(([day, list]) => (
                      <Fragment key={day}>
                        <tr className="mem-table-group-header">
                          <th scope="rowgroup" colSpan={canWrite ? 5 : 4}>{day}</th>
                        </tr>
                        {list.map((item) => {
                          const meta = categoryMeta(item.category);
                          return (
                            <tr key={item.id} className="mem-table-row">
                              <td className="mem-td-title">
                                <button type="button" className="mem-row-open" onClick={() => setSelected(item)}>
                                  <span className="mem-row-icon" data-cat={item.category} aria-hidden="true">{meta.icon}</span>
                                  <span className="mem-title-text">
                                    <span className="mem-row-title">{item.title}</span>
                                    <span className="type-caption mem-table-content-preview">{item.content}</span>
                                  </span>
                                </button>
                              </td>
                              <td className="mem-td-category mem-col-category">
                                <span className="mem-flag-row">
                                  <CategoryChip category={item.category} />
                                  <MemoryFlags item={item} />
                                </span>
                              </td>
                              <td className="mem-td-source mem-col-source">
                                <MemoryOrigin item={item} />
                              </td>
                              <td className="mem-td-date mem-col-time">
                                <span className="type-caption">{format(new Date(item.createdAt), "HH:mm")}</span>
                              </td>
                              {canWrite && (
                                <td className="mem-td-actions mem-col-actions">
                                  <button
                                    type="button"
                                    className="ui-icon-btn ui-icon-btn--sm"
                                    onClick={() => openEdit(item)}
                                    aria-label={`Edit memory: ${item.title}`}
                                  >
                                    <Pencil size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    className="ui-icon-btn ui-icon-btn--sm mem-card-action-btn"
                                    onClick={() => handleDelete(item)}
                                    disabled={deletingId === item.id}
                                    aria-label={`Delete memory: ${item.title}`}
                                  >
                                    {deletingId === item.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                                  </button>
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
                </>
              )}

              {!error && total > 0 && (
                <Pagination className="mem-pagination" page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
              )}
            </section>
          </div>

          <MemoryRightSidebar stats={stats} sourceChartData={sourceChartData} canWrite={canWrite} />
        </div>
        </>
        )}
      </div>

      <MemoryFormDialog
        open={formOpen}
        memory={editing}
        onClose={() => setFormOpen(false)}
        onSaved={() => {
          setFormOpen(false);
          setEditing(null);
          load();
        }}
      />

      <Suspense fallback={null}>
        <DeepLink params={["new"]} onOpen={onDeepLink} />
      </Suspense>
      <UrlParamSync name="view" value={view} onChange={setView} values={VIEWS} defaultValue="timeline" />
      {/* The timeline's filters, once we know which view this person gets. */}
      {!authLoading && !managing && (
        <>
          <UrlParamSync name="category" value={category} onChange={setCategory} values={CATEGORY_VALUES} defaultValue="all" />
          <UrlParamSync name="status" value={status} onChange={setStatus} values={STATUS_VALUES} defaultValue="active" />
          <UrlParamSync name="source" value={source} onChange={setSource} defaultValue="all" />
        </>
      )}

      <MemoryDetailDialog
        memory={selected}
        canWrite={canWrite}
        onClose={() => setSelected(null)}
        onEdit={openEdit}
        onDelete={handleDelete}
        onRestore={handleRestore}
        onOpenOther={openById}
      />
    </main>
  );
}
