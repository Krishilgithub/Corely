"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import {
  Download,
  RotateCw,
  AlertTriangle,
  AlertOctagon,
  ListChecks,
  Plug,
  Search,
  ArrowRight,
  Activity,
  BookOpen,
  MessageSquare,
  Users,
  Settings2,
  Info,
  Lightbulb,
  MoreHorizontal,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { PieChart, Pie, Cell, LineChart, Line, CartesianGrid, XAxis, YAxis, ResponsiveContainer, Tooltip } from "recharts";
import { toast } from "sonner";
import { PageHeader } from "@/components/ui/page-header";
import { StatTile } from "@/components/ui/stat-tile";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge } from "@/components/ui/status-badge";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { AnimatedTabs } from "@/components/ui/animated-tabs";
import { SourceLogo } from "@/components/ui/source-logo";
import { ErrorState, Pagination } from "@/components/ui/feedback";
import { PAGE_SIZE_OPTIONS, usePagedList } from "@/components/ui/use-paged-list";
import { Dialog } from "@/components/ui/dialog";
import { ListGroup, ListRow } from "@/components/ui/list-group";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { TopBarActions } from "../components/mobile/TopBarActions";
import { UrlParamSync } from "../components/UrlParamSync";
import type { Insight } from "@/lib/insights-generator";
import { SIGNAL_ICONS, priorityTone } from "../components/InsightsPanel";
import { formatTimeAgo } from "../components/time-ago";
import { useAuth } from "../../lib/auth-context";
import { ContentInsights } from "./components/ContentInsights";
import "./insights.css";

// Two views. "Found in your content": proactive, evidence-backed insights Noviant
// generates after syncs and nightly (lib/insights, persisted). "Workspace health":
// rule-based checks run on real rows each time they load (lib/insights-generator.ts).

interface TimelinePoint {
  date: string;
  documents: number;
  chats: number;
}

interface InsightsResponse {
  insights: Insight[];
  timeline: TimelinePoint[];
  checkedAt: string;
}

// Kept in step with INSIGHT_CATEGORIES / INSIGHT_PRIORITIES in lib/insights-generator.ts
// (that module is server-only, so only its types are imported here).
const CATEGORIES = ["Sources", "Knowledge", "Usage", "People", "Setup"] as const;
const PRIORITIES = ["Critical", "High", "Medium", "Low"] as const;
const ALL = "All";
// Priority filter value for "Critical, high or medium" (what the "Need action" tile counts).
const NEED_ACTION = "action";
// Address values: ?view=health, and in that view ?category= ?priority= ?about= (the KPI tiles link to them).
const VIEWS = ["content", "health"] as const;
const CATEGORY_VALUES = [ALL, ...CATEGORIES];
const PRIORITY_VALUES = [ALL, NEED_ACTION, ...PRIORITIES];
const HEALTH = "/dashboard/insights?view=health";

const CATEGORY_ICONS: Record<string, LucideIcon> = {
  Sources: Plug,
  Knowledge: BookOpen,
  Usage: MessageSquare,
  People: Users,
  Setup: Settings2,
};

const PIE_COLORS: Record<string, string> = {
  Critical: "var(--in-pie-1)",
  High: "var(--in-pie-2)",
  Medium: "var(--in-pie-3)",
  Low: "var(--in-pie-4)",
};

// Chart tooltip: surface card, hairline border, 12px semibold text. Works in both themes.
function InsightsChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { name?: string; value?: number | string }[];
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="in-chart-tooltip">
      <p className="in-chart-tooltip__label">{label}</p>
      {payload.map((p) => (
        <p key={p.name}>
          {p.value} {p.name}
        </p>
      ))}
    </div>
  );
}

function csvCell(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

export default function InsightsPage() {
  const { hasPermission } = useAuth();
  // ?view=health opens the rule-based checks (links from Home's workspace signals); UrlParamSync below.
  const [view, setView] = useState<"content" | "health">("content");
  const [data, setData] = useState<InsightsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [category, setCategory] = useState<string>(ALL);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedPriority, setSelectedPriority] = useState(ALL);
  const [selectedSource, setSelectedSource] = useState(ALL);

  const load = useCallback(async (opts?: { announce?: boolean }) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<InsightsResponse>("/api/insights");
      setData({ insights: res.insights || [], timeline: res.timeline || [], checkedAt: res.checkedAt });
      if (opts?.announce) toast.success("Checks ran again", { description: `${res.insights?.length ?? 0} signals found.` });
    } catch (err) {
      const msg = errorMessage(err, "Couldn't run the workspace checks. Try again.");
      setError(msg);
      if (opts?.announce) toast.error("Couldn't run the checks", { description: msg });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Pull to refresh on phones runs the checks again.
  useRefreshHandler(() => load());
  // Phone "⋯" menu in the top bar (Run checks again, Export CSV).
  const [actionsOpen, setActionsOpen] = useState(false);

  const insights = useMemo(() => data?.insights ?? [], [data]);
  const timeline = data?.timeline ?? [];

  // ── Counts (real, from this run only) ─────────────────────────────────────
  const stats = useMemo(() => {
    const count = (fn: (i: Insight) => boolean) => insights.filter(fn).length;
    return {
      needAction: count((i) => i.priority !== "Low"),
      critical: count((i) => i.priority === "Critical"),
      sourceIssues: count((i) => i.category === "Sources" && i.priority !== "Low"),
      total: insights.length,
    };
  }, [insights]);

  const pieData = useMemo(
    () =>
      PRIORITIES.map((p) => ({ name: p, value: insights.filter((i) => i.priority === p).length, color: PIE_COLORS[p] })).filter(
        (d) => d.value > 0
      ),
    [insights]
  );

  const categoryCounts = useMemo(
    () =>
      CATEGORIES.map((c) => ({ name: c, value: insights.filter((i) => i.category === c).length }))
        .filter((c) => c.value > 0)
        .sort((a, b) => b.value - a.value),
    [insights]
  );
  const maxCategoryValue = Math.max(...categoryCounts.map((c) => c.value), 1);

  const hasTimelineData = timeline.some((p) => p.documents > 0 || p.chats > 0);

  // Source filter options: the sources the loaded signals really mention.
  const sourceOptions = useMemo(() => {
    const map = new Map<string, string | null>();
    insights.forEach((i) => {
      if (i.source && !map.has(i.source)) map.set(i.source, i.sourceType);
    });
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [insights]);

  // ── Filtering ─────────────────────────────────────────────────────────────
  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return insights.filter((item) => {
      if (category !== ALL && item.category !== category) return false;
      if (selectedPriority === NEED_ACTION ? item.priority === "Low" : selectedPriority !== ALL && item.priority !== selectedPriority) return false;
      if (selectedSource !== ALL && item.source !== selectedSource) return false;
      if (q && !item.title.toLowerCase().includes(q) && !item.description.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [insights, category, selectedPriority, selectedSource, searchQuery]);

  // Ten signals a page; any filter change starts again from the first page.
  const paged = usePagedList(filtered, { resetKey: `${category}|${selectedPriority}|${selectedSource}|${searchQuery}` });
  const visible = paged.pageRows;
  const filtersActive = category !== ALL || selectedPriority !== ALL || selectedSource !== ALL || searchQuery.trim() !== "";

  const clearFilters = () => {
    setCategory(ALL);
    setSearchQuery("");
    setSelectedPriority(ALL);
    setSelectedSource(ALL);
  };

  const handleExport = () => {
    const headers = ["Signal", "Details", "Category", "Priority", "About", "Last event", "Fix at"];
    const rows = filtered.map((r) =>
      [r.title, r.description, r.category, r.priority, r.source, r.createdAt ?? "", r.href].map((v) => csvCell(String(v))).join(",")
    );
    const csv = [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "workspace-signals.csv";
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Export ready", { description: `${filtered.length} signal${filtered.length === 1 ? "" : "s"} saved as CSV.` });
  };

  const firstLoad = loading && !data;
  const canExport = Boolean(data) && filtered.length > 0;

  return (
    <main className="db-content in-container">
      {/* Phones: the two page actions live behind a ⋯ button in the top bar. */}
      {view === "health" && <TopBarActions>
        <button
          type="button"
          className="mtb-icon-btn press"
          aria-label="Insights actions"
          aria-haspopup="dialog"
          onClick={() => setActionsOpen(true)}
        >
          <MoreHorizontal size={20} aria-hidden="true" />
        </button>
      </TopBarActions>}
      <Dialog open={actionsOpen} onClose={() => setActionsOpen(false)} title="Insights" size="sm">
        <ListGroup>
          <ListRow
            icon={RotateCw}
            tone="blue"
            label={loading && data ? "Checking..." : "Run checks again"}
            hint="Re-run every rule on your workspace now"
            chevron={false}
            onClick={() => {
              setActionsOpen(false);
              if (!loading) load({ announce: true });
            }}
          />
          <ListRow
            icon={Download}
            tone="green"
            label="Export CSV"
            hint={canExport ? `${filtered.length} signal${filtered.length === 1 ? "" : "s"} shown now` : "No signals to export"}
            chevron={false}
            onClick={
              canExport
                ? () => {
                    setActionsOpen(false);
                    handleExport();
                  }
                : undefined
            }
          />
        </ListGroup>
      </Dialog>

      <PageHeader
        eyebrow="Knowledge"
        title="Insights"
        subtitle={
          view === "content"
            ? "Blockers, risks, contradicting decisions and stale knowledge Noviant found across your tools, with the sources it found them in."
            : "Workspace health: rule-based checks on your sources, documents, questions and members. They run again each time this page loads."
        }
        className="in-header"
        actions={
          view === "health" && <>
            <button
              type="button"
              className="ui-btn ui-btn--secondary"
              onClick={() => load({ announce: true })}
              disabled={loading}
              aria-busy={loading}
            >
              <RotateCw className={loading && data ? "in-spin" : undefined} aria-hidden="true" />
              {loading && data ? "Checking..." : "Run checks again"}
            </button>
            <button
              type="button"
              className="ui-btn ui-btn--secondary"
              onClick={handleExport}
              disabled={!canExport}
            >
              <Download aria-hidden="true" />
              Export CSV
            </button>
          </>
        }
      >
        <AnimatedTabs
          label="Insights view"
          className="in-view-tabs"
          items={[
            { value: "content", label: "Found in your content", icon: <Lightbulb aria-hidden="true" /> },
            { value: "health", label: "Workspace health", icon: <Activity aria-hidden="true" /> },
          ]}
          value={view}
          onChange={(v) => setView(v)}
        />
      </PageHeader>

      <UrlParamSync name="view" value={view} onChange={setView} values={VIEWS} defaultValue="content" />
      {view === "health" && (
        <>
          <UrlParamSync name="category" value={category} onChange={setCategory} values={CATEGORY_VALUES} defaultValue={ALL} />
          <UrlParamSync name="priority" value={selectedPriority} onChange={setSelectedPriority} values={PRIORITY_VALUES} defaultValue={ALL} />
          <UrlParamSync name="about" value={selectedSource} onChange={setSelectedSource} defaultValue={ALL} />
        </>
      )}

      {view === "content" ? (
        <ContentInsights canWrite={hasPermission("insights:write")} />
      ) : error && !data ? (
        <ErrorState title="We couldn't run the workspace checks" message={error} onRetry={() => load()} />
      ) : (
        <>
          {error && data && (
            <ErrorState compact title="The latest check failed" message={`Showing the previous results. ${error}`} onRetry={() => load()} />
          )}

          {/* ── KPI tiles ── */}
          <div className="in-stats-grid" aria-busy={firstLoad}>
            <StatTile well="accent" icon={<ListChecks />} value={stats.needAction} label="Need action" note="Critical, high or medium" loading={firstLoad} href={`${HEALTH}&priority=${NEED_ACTION}`} />
            <StatTile
              well="neutral"
              icon={<AlertOctagon />}
              value={stats.critical}
              label="Critical"
              note={stats.critical > 0 ? "Fix these first" : "None right now"}
              noteTone={stats.critical > 0 ? "error" : "success"}
              loading={firstLoad}
              href={`${HEALTH}&priority=Critical`}
            />
            <StatTile well="neutral" icon={<Plug />} value={stats.sourceIssues} label="Source issues" note="Sync and connection checks" loading={firstLoad} href={`${HEALTH}&category=Sources&priority=${NEED_ACTION}`} />
            <StatTile well="neutral" icon={<Activity />} value={stats.total} label="All signals" note="From this run of the checks" loading={firstLoad} href={HEALTH} />
          </div>

          {/* ── Category tabs + filters ── */}
          <div className="in-filters">
            <FilterToolbar
              search={{ value: searchQuery, onChange: setSearchQuery, placeholder: "Search signals..." }}
              onClearAll={clearFilters}
              filters={[
                {
                  id: "category",
                  label: "Category",
                  options: CATEGORIES.map((c) => ({ value: c, label: c, count: insights.filter((i) => i.category === c).length })),
                  value: category,
                  onChange: setCategory,
                  emptyValue: ALL,
                },
                {
                  id: "priority",
                  label: "Priority",
                  options: [{ value: NEED_ACTION, label: "Need action (critical, high or medium)" }, ...PRIORITIES.map((v) => ({ value: v, label: v }))],
                  value: selectedPriority,
                  onChange: setSelectedPriority,
                  emptyValue: ALL,
                },
                {
                  id: "source",
                  label: "About",
                  options: sourceOptions.map(([name, type]) => ({
                    value: name,
                    label: name,
                    icon: type ? <SourceLogo type={type} size={14} tile={false} /> : undefined,
                  })),
                  value: selectedSource,
                  onChange: setSelectedSource,
                  emptyValue: ALL,
                },
              ]}
            />
          </div>

          {/* ── Main layout ── */}
          <div className="in-main-grid">
            <section className="in-table-container" aria-label="Signals" aria-busy={loading}>
              <div className="in-list-head" aria-hidden="true">
                <span>Signal</span>
                <span>Priority</span>
                <span>Last event</span>
                <span />
              </div>

              {firstLoad ? (
                <div>
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div className="in-skeleton-row" key={`skel-${i}`}>
                      <div className="in-skeleton-main">
                        <div className="ui-skeleton in-skel-icon" />
                        <div className="in-skeleton-lines">
                          <div className="ui-skeleton in-skel-line in-skel-line--title" />
                          <div className="ui-skeleton in-skel-line" />
                        </div>
                      </div>
                      <div className="in-skeleton-cell"><div className="ui-skeleton in-skel-pill" /></div>
                      <div className="in-skeleton-cell"><div className="ui-skeleton in-skel-pill" /></div>
                    </div>
                  ))}
                </div>
              ) : visible.length > 0 ? (
                <ul className="in-list">
                  {visible.map((item) => {
                    const Icon = SIGNAL_ICONS[item.iconType] || Activity;
                    return (
                      <li key={item.id}>
                        <Link href={item.href} className="in-row">
                          <span className="in-insight-col">
                            {item.sourceType ? (
                              <SourceLogo type={item.sourceType} size={16} tileSize={32} />
                            ) : (
                              <span className="in-insight-icon" aria-hidden="true">
                                <Icon size={16} />
                              </span>
                            )}
                            <span className="in-insight-text">
                              <span className="in-insight-title">{item.title}</span>
                              <span className="sr-only">Category: {item.category}.</span>
                              <span className="in-insight-desc">{item.description}</span>
                            </span>
                          </span>
                          <span className="in-cell">
                            <StatusBadge tone={priorityTone(item.priority)} dot>
                              {item.priority}
                            </StatusBadge>
                          </span>
                          <span className="in-cell type-caption in-time">
                            {item.createdAt ? formatTimeAgo(item.createdAt) : "—"}
                          </span>
                          <span className="in-cell in-action">
                            {item.actionLabel}
                            <ArrowRight aria-hidden="true" />
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <EmptyState
                  icon={insights.length === 0 ? <ListChecks /> : <Search />}
                  title={insights.length === 0 ? "No signals right now" : "No signals match your filters"}
                  description={
                    insights.length === 0
                      ? "None of the checks found anything. They run again each time you open this page."
                      : "Try a different search, or clear the filters to see every signal."
                  }
                  action={
                    insights.length > 0 && filtersActive ? (
                      <button type="button" className="ui-btn ui-btn--secondary" onClick={clearFilters}>
                        Clear all filters
                      </button>
                    ) : undefined
                  }
                />
              )}

              {!firstLoad && filtered.length > 0 && (
                <div className="in-table-footer">
                  {filtered.length > PAGE_SIZE_OPTIONS[0] ? (
                    <Pagination {...paged.pagination} noun={filtered.length === 1 ? "signal" : "signals"} />
                  ) : (
                    <span className="type-caption">
                      Showing {filtered.length} signal{filtered.length === 1 ? "" : "s"}
                    </span>
                  )}
                  {data?.checkedAt && <span className="type-caption in-table-footer__checked">Checked {formatTimeAgo(data.checkedAt)}</span>}
                </div>
              )}
            </section>

            {/* ── Right column ── */}
            <div className="in-sidebar">
              <div className="ui-card in-side-card">
                <div className="in-side-header">
                  <h2 className="type-heading">By priority</h2>
                </div>
                <div className="in-donut-row">
                  <div className="in-donut">
                    {pieData.length === 0 && <div className="in-donut-track" />}
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={pieData}
                          innerRadius={50}
                          outerRadius={70}
                          paddingAngle={2}
                          cornerRadius={4}
                          dataKey="value"
                          stroke="none"
                          isAnimationActive={false}
                        >
                          {pieData.map((entry) => (
                            <Cell key={entry.name} fill={entry.color} />
                          ))}
                        </Pie>
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="in-donut-center">
                      <span className="type-metric">{insights.length}</span>
                      <span className="type-caption">Signals</span>
                    </div>
                  </div>
                  <ul className="in-legend">
                    {pieData.map((d) => (
                      <li className="in-legend-item" key={d.name}>
                        <span className="in-legend-dot" style={{ backgroundColor: d.color }} aria-hidden="true" />
                        <span className="in-legend-value">{d.value}</span>
                        <span className="in-legend-name">{d.name}</span>
                      </li>
                    ))}
                    {pieData.length === 0 && <li className="type-caption">{firstLoad ? <span className="ui-skeleton in-side-skel" role="status" aria-label="Loading" /> : "No signals yet."}</li>}
                  </ul>
                </div>
              </div>

              <div className="ui-card in-side-card">
                <div className="in-side-header">
                  <h2 className="type-heading">Knowledge growth</h2>
                </div>
                <p className="type-caption">Running totals of indexed documents and chats started, last 6 weeks.</p>
                {!hasTimelineData ? (
                  firstLoad ? <div className="ui-skeleton in-side-skel in-side-skel--chart" role="status" aria-label="Loading" /> : <p className="type-caption">No documents or chats yet.</p>
                ) : (
                  <>
                    <div className="in-chart">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={timeline} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                          <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--divider)" />
                          <XAxis
                            dataKey="date"
                            axisLine={false}
                            tickLine={false}
                            tick={{ fontSize: 12, fontWeight: 600, fill: "var(--text-tertiary)" }}
                            dy={8}
                          />
                          <YAxis hide domain={[0, "dataMax"]} />
                          <Tooltip
                            content={<InsightsChartTooltip />}
                            cursor={{ stroke: "var(--border-strong)", strokeWidth: 1, strokeDasharray: "3 3" }}
                          />
                          <Line
                            type="monotone"
                            name="documents"
                            dataKey="documents"
                            stroke="var(--accent-fill)"
                            strokeWidth={2}
                            dot={false}
                            activeDot={{ r: 4, fill: "var(--accent-fill)", stroke: "var(--surface)", strokeWidth: 2 }}
                          />
                          <Line
                            type="monotone"
                            name="chats"
                            dataKey="chats"
                            stroke="var(--in-series-2)"
                            strokeWidth={2}
                            dot={false}
                            activeDot={{ r: 4, fill: "var(--in-series-2)", stroke: "var(--surface)", strokeWidth: 2 }}
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                    <ul className="in-chart-legend">
                      <li><span className="in-legend-dot in-legend-dot--accent" aria-hidden="true" />Documents</li>
                      <li><span className="in-legend-dot in-legend-dot--muted" aria-hidden="true" />Chats</li>
                    </ul>
                  </>
                )}
              </div>

              <div className="ui-card in-side-card">
                <div className="in-side-header">
                  <h2 className="type-heading">By category</h2>
                </div>
                {categoryCounts.length === 0 ? (
                  firstLoad ? <div className="ui-skeleton in-side-skel" role="status" aria-label="Loading" /> : <p className="type-caption">No signals yet.</p>
                ) : (
                  <ul className="in-progress-list">
                    {categoryCounts.map((cat) => {
                      const CatIcon = CATEGORY_ICONS[cat.name] || Activity;
                      return (
                        <li key={cat.name}>
                          <button
                            type="button"
                            className="in-progress-row"
                            aria-pressed={category === cat.name}
                            onClick={() => setCategory(category === cat.name ? ALL : cat.name)}
                          >
                            <span className="in-progress-label">
                              <span className="in-progress-label-icon" aria-hidden="true">
                                <CatIcon size={12} />
                              </span>
                              {cat.name}
                            </span>
                            <span className="in-progress-bg" aria-hidden="true">
                              <span className="in-progress-fill" style={{ width: `${(cat.value / maxCategoryValue) * 100}%` }} />
                            </span>
                            <span className="in-progress-value">{cat.value}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="ui-card in-cta-card">
                <div className="in-cta-head">
                  <span className="ui-icon-well ui-icon-well--sm" aria-hidden="true">
                    <Info />
                  </span>
                  <span className="type-heading">How these checks work</span>
                </div>
                <p className="type-caption in-cta-text">
                  Each signal is a fixed rule over real workspace data: source status and last sync, documents indexed,
                  questions that found no matching documents, answers marked unhelpful, and members and teams. Priority is
                  set by the rule. Select a signal to open the page where you can fix it.
                </p>
                <Link href="/dashboard/sources" className="ui-btn ui-btn--secondary ui-btn--sm">
                  <AlertTriangle aria-hidden="true" />
                  Check sources
                </Link>
              </div>
            </div>
          </div>
        </>
      )}
    </main>
  );
}
