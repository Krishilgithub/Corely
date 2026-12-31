"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { ErrorState, Pagination } from "@/components/ui/feedback";
import { usePagedList } from "@/components/ui/use-paged-list";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useIsCompact, useRefreshHandler } from "@/lib/mobile";
import { format } from "date-fns";
import { FolderKanban, Plus, Search, LayoutGrid, List, FileText, Brain, Inbox, Pencil, CalendarClock, Users } from "lucide-react";
import { useAuth } from "../../lib/auth-context";
import { PageHeader } from "@/components/ui/page-header";
import { StatTile } from "@/components/ui/stat-tile";
import { trackSpotlight } from "@/components/ui/fx";
import { Avatar } from "../teams/components/AvatarStack";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SourceLogo } from "@/components/ui/source-logo";
import ProjectFormModal from "./components/ProjectFormModal";
import { ChipRow } from "@/app/dashboard/components/mobile/ActionSheet";
import { UrlParamSync } from "@/app/dashboard/components/UrlParamSync";
import { PHASES, STATUS_LABEL, STATUS_TONE, projectInitials, projectTimeline, personName, type ProjectStatus, type ProjectSummary } from "./types";
import "./projects.css";

const FILTERS: Array<{ value: "all" | ProjectStatus; label: string }> = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "planning", label: "Planning" },
  { value: "on_hold", label: "On hold" },
  { value: "completed", label: "Completed" },
  { value: "archived", label: "Archived" },
];

const FILTER_VALUES = FILTERS.map(f => f.value);

const ago = (v: string | null) => (v ? formatDistanceToNow(new Date(v), { addSuffix: true }) : "No activity yet");

/**
 * The phone's Create sheet links to /dashboard/projects?new=1. Open "New project", then take the
 * param off the address (keeping any others). Kept in its own component because
 * useSearchParams needs a Suspense boundary in Next 15.
 */
function NewProjectParam({ ready, onNew }: { ready: boolean; onNew: () => void }) {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const wantsNew = params.get("new") === "1";
  const pending = useRef(false);
  useEffect(() => {
    if (!ready) return;
    if (wantsNew) {
      // Tidy the address first. The sheet opens once the router has caught up, so its own
      // Back-to-close history entry lands on top of the tidied address and isn't overwritten.
      pending.current = true;
      const rest = new URLSearchParams(params.toString());
      rest.delete("new");
      const qs = rest.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    } else if (pending.current) {
      pending.current = false;
      onNew();
    }
  }, [ready, wantsNew, onNew, params, pathname, router]);
  return null;
}

const phaseLabel = (v: string | null) => PHASES.find(x => x.value === v)?.label ?? null;

/** Initials tile for a project; active projects get the brand tint. */
function ProjectTile({ p }: { p: ProjectSummary }) {
  return <span className={`pj-tile${p.status === "active" ? " pj-tile--accent" : ""}`} aria-hidden="true">{projectInitials(p)}</span>;
}

function Owner({ p }: { p: ProjectSummary }) {
  if (!p.owner) return <span className="pj-sub pj-owner"><span className="pj-owner__none" aria-hidden="true"><Users size={12} /></span>No owner</span>;
  return (
    <span className="pj-owner">
      <Avatar person={p.owner} size="sm" />
      <span className="pj-owner__name">{personName(p.owner)}</span>
    </span>
  );
}

function SourceChips({ types, max = 5 }: { types?: string[]; max?: number }) {
  if (!types || types.length === 0) return <span className="pj-sub">Not linked</span>;
  const rest = types.length - max;
  return (
    <span className="pj-chips">
      {types.slice(0, max).map(t => <SourceLogo key={t} type={t} size={13} tileSize={24} />)}
      {rest > 0 && <span className="pj-chip-more">+{rest}</span>}
      <span className="sr-only">{types.length} source {types.length === 1 ? "type" : "types"}</span>
    </span>
  );
}

/** Target date, plus how much of the planned time has passed when both dates are set (time, not work). */
function Timeline({ p, wide = false }: { p: ProjectSummary; wide?: boolean }) {
  const t = projectTimeline(p);
  if (t.kind === "none") return wide ? null : <span className="pj-sub">No target date</span>;
  const sameYear = t.target.getFullYear() === new Date().getFullYear();
  const due = `${t.overdue ? "Overdue · " : "Due "}${format(t.target, sameYear ? "d MMM" : "d MMM yyyy")}`;
  return (
    <span className={`pj-timeline${wide ? " pj-timeline--wide" : ""}`} data-overdue={t.overdue || undefined}>
      <span className="pj-timeline__label">
        <CalendarClock aria-hidden="true" />
        {due}
        {t.kind === "range" && <span className="pj-timeline__pct" title="Share of the time between start and target that has passed">{t.pct}%{wide ? " of time" : ""}</span>}
      </span>
      {t.kind === "range" && (
        <span
          className="pj-timeline__bar"
          role="meter"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={t.pct}
          aria-label={`${t.pct}% of the time between start and target has passed`}
        >
          <span style={{ width: `${t.pct}%` }} />
        </span>
      )}
    </span>
  );
}

/**
 * Under the list, a Vyapar-style pair: upcoming target dates (7 of 12 columns) beside a status
 * breakdown (5 of 12). Each status row filters the list above.
 */
function ProjectsOverview({
  projects,
  counts,
  onFilter,
}: {
  projects: ProjectSummary[];
  counts: Record<string, number>;
  onFilter: (f: "all" | ProjectStatus) => void;
}) {
  const upcoming = projects
    .map(p => ({ p, t: projectTimeline(p) }))
    .filter(({ p, t }) => t.kind !== "none" && p.status !== "completed" && p.status !== "archived")
    .sort((a, b) => (a.t.kind === "none" || b.t.kind === "none" ? 0 : a.t.target.getTime() - b.t.target.getTime()))
    .slice(0, 5);
  const max = Math.max(1, ...FILTERS.slice(1).map(f => counts[f.value] ?? 0));

  return (
    <div className="pj-overview">
      <section className="db-panel" aria-labelledby="pj-upcoming-title">
        <div className="db-panel-header">
          <h2 id="pj-upcoming-title" className="db-panel-title type-heading">
            <CalendarClock aria-hidden="true" />
            Coming up
          </h2>
          <span className="pj-sub">Target dates, soonest first</span>
        </div>
        <div className="db-panel-body">
          {upcoming.length === 0 ? (
            <p className="pj-sub pj-overview__empty">No open project has a target date yet. Add one when you edit a project.</p>
          ) : (
            <ul className="pj-upcoming">
              {upcoming.map(({ p }) => (
                <li key={p.id}>
                  <Link href={`/dashboard/projects/${p.id}`} className="pj-upcoming__row">
                    <ProjectTile p={p} />
                    <span className="pj-upcoming__id">
                      <span className="pj-name">{p.name}</span>
                      <span className="pj-sub">{personName(p.owner) || "No owner"}</span>
                    </span>
                    <span className="pj-upcoming__time"><Timeline p={p} /></span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="db-panel" aria-labelledby="pj-status-title">
        <div className="db-panel-header">
          <h2 id="pj-status-title" className="db-panel-title type-heading">
            <FolderKanban aria-hidden="true" />
            By status
          </h2>
          <span className="pj-sub">{projects.length.toLocaleString()} projects</span>
        </div>
        <div className="db-panel-body">
          <ul className="pj-status-bars">
            {FILTERS.slice(1).map(f => {
              const n = counts[f.value] ?? 0;
              return (
                <li key={f.value}>
                  <button type="button" className="pj-status-bar" onClick={() => onFilter(f.value)} data-empty={n === 0 || undefined}>
                    <span className="pj-status-bar__line">
                      <span>{f.label}</span>
                      <b>{n}</b>
                    </span>
                    <span className="pj-status-bar__track" aria-hidden="true">
                      <span data-status={f.value} style={{ width: `${(n / max) * 100}%` }} />
                    </span>
                    <span className="sr-only">: show these projects</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </section>
    </div>
  );
}

export default function ProjectsPage() {
  const router = useRouter();
  const { hasPermission, isLoading: authLoading } = useAuth();
  const canManage = hasPermission("projects:manage");
  const compact = useIsCompact();

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | ProjectStatus>("all");
  const [query, setQuery] = useState("");
  const [view, setView] = useState<"table" | "grid">("table");
  const [modal, setModal] = useState<{ open: boolean; project: ProjectSummary | null }>({ open: false, project: null });

  const load = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      setProjects(await apiFetch<ProjectSummary[]>("/api/projects"));
    } catch (err) {
      setError(errorMessage(err, "Couldn't load projects."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useRefreshHandler(load);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: projects.length };
    for (const p of projects) c[p.status] = (c[p.status] ?? 0) + 1;
    return c;
  }, [projects]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects.filter(p => {
      if (filter !== "all" && p.status !== filter) return false;
      if (!q) return true;
      return [p.name, p.key, p.description, ...(p.aliases ?? [])].some(v => v?.toLowerCase().includes(q));
    });
  }, [projects, filter, query]);

  const paged = usePagedList(visible, { resetKey: `${filter}|${query}` });

  const totals = useMemo(() => ({
    active: projects.filter(p => p.status === "active").length,
    documents: projects.reduce((n, p) => n + p.counts.documents, 0),
    memories: projects.reduce((n, p) => n + p.counts.memories, 0),
    suggestions: projects.reduce((n, p) => n + p.counts.suggestions, 0),
  }), [projects]);

  // Where each KPI tile leads: the list filtered by status, or, when only one project has what a
  // tile counts, that project's tab listing it (the list shows no per-project suggestions).
  const tileHref = (count: (p: ProjectSummary) => number, tab: string) => {
    const withAny = projects.filter(p => count(p) > 0);
    return withAny.length === 1 ? `/dashboard/projects/${withAny[0].id}?${tab}` : "/dashboard/projects";
  };

  const openNew = () => setModal({ open: true, project: null });
  const openNewFromLink = useCallback(() => {
    if (canManage) setModal({ open: true, project: null });
    else toast.error("Only people who can manage projects can create one. Ask a workspace admin.");
  }, [canManage]);

  return (
    <div className="db-content pj-page">
      <Suspense fallback={null}>
        <NewProjectParam ready={!authLoading} onNew={openNewFromLink} />
      </Suspense>
      <UrlParamSync name="status" value={filter} onChange={setFilter} values={FILTER_VALUES} defaultValue="all" />
      <PageHeader
        title="Projects"
        subtitle="Every project in development, with the memory Noviant has gathered for each one."
        actions={canManage && (
          <button type="button" className="ui-btn ui-btn--primary" onClick={openNew}>
            <Plus /> New project
          </button>
        )}
      />

      <div className="pj-kpis">
        <StatTile
          icon={<FolderKanban />}
          label={compact ? "Active" : "Active projects"}
          value={totals.active}
          loading={loading}
          note={compact ? undefined : `${projects.length.toLocaleString()} in total`}
          href="/dashboard/projects?status=active"
        />
        <StatTile
          icon={<FileText />}
          well="neutral"
          label="Documents"
          value={totals.documents}
          loading={loading}
          note={compact ? undefined : "From linked sources"}
          href={tileHref(p => p.counts.documents, "tab=sources")}
        />
        <StatTile
          icon={<Brain />}
          well="neutral"
          label="Memories"
          value={totals.memories}
          loading={loading}
          note={compact ? undefined : "Decisions and risks"}
          href={tileHref(p => p.counts.memories, "tab=memory")}
        />
        <StatTile
          icon={<Inbox />}
          well={totals.suggestions > 0 ? "warning" : "neutral"}
          label="To review"
          value={totals.suggestions}
          loading={loading}
          note={compact ? undefined : totals.suggestions > 0 ? "Suggested documents" : "Nothing waiting"}
          noteTone={totals.suggestions > 0 ? "warning" : "neutral"}
          href={tileHref(p => p.counts.suggestions, "tab=sources&docs=suggested")}
        />
      </div>

      {compact && (
        <ChipRow
          label="Filter by status"
          value={filter}
          onChange={setFilter}
          chips={FILTERS.map(f => ({ value: f.value, label: f.label, count: counts[f.value] ?? 0 }))}
        />
      )}

      <FilterToolbar
        search={{ value: query, onChange: setQuery, placeholder: "Search projects" }}
        filters={compact ? [] : [
          {
            id: "status",
            label: "Status",
            options: FILTERS.slice(1).map(f => ({ value: f.value, label: f.label, count: counts[f.value] ?? 0 })),
            value: filter,
            onChange: v => setFilter(v as typeof filter),
            emptyValue: "all",
          },
        ]}
        actions={compact ? undefined : (
          <SegmentedControl
            label="View"
            size="sm"
            value={view}
            onChange={setView}
            segments={[
              { value: "table", label: <span className="sr-only">Table view</span>, icon: <List size={16} aria-hidden="true" /> },
              { value: "grid", label: <span className="sr-only">Card view</span>, icon: <LayoutGrid size={16} aria-hidden="true" /> },
            ]}
          />
        )}
      />

      {error ? (
        <div className="ui-card">
          <ErrorState title="Couldn't load projects" message={error} onRetry={load} />
        </div>
      ) : loading ? (
        <div className="pj-stack">
          {[0, 1, 2].map(i => <div key={i} className="ui-skeleton pj-skel-row" />)}
        </div>
      ) : projects.length === 0 ? (
        <div className="ui-card">
          <EmptyState
            icon={<FolderKanban />}
            title="No projects yet"
            description="Create a project, then link its Slack channels, docs and repos. Noviant builds the project's memory from them."
            action={canManage && <button type="button" className="ui-btn ui-btn--primary" onClick={openNew}><Plus /> New project</button>}
          />
        </div>
      ) : visible.length === 0 ? (
        <div className="ui-card">
          <EmptyState compact icon={<Search />} title="No projects match" description="Try another status or search term." />
        </div>
      ) : compact ? (
        <ul className="pj-mlist" aria-label="Projects">
          {paged.pageRows.map(p => (
            <li key={p.id}>
              <Link href={`/dashboard/projects/${p.id}`} className="pj-mcard press">
                <span className="pj-mcard__head">
                  <ProjectTile p={p} />
                  <span className="pj-mcard__id">
                    <span className="pj-mcard__name">{p.name}</span>
                    <span className="pj-sub">{[personName(p.owner), p.team?.name].filter(Boolean).join(" · ")}</span>
                  </span>
                  <StatusBadge tone={STATUS_TONE[p.status]} dot>{STATUS_LABEL[p.status]}</StatusBadge>
                </span>
                <span className="pj-mcard__foot">
                  {p.sourceTypes && p.sourceTypes.length > 0 ? (
                    <span className="pj-mcard__srcs">
                      {p.sourceTypes.slice(0, 4).map(t => <SourceLogo key={t} type={t} size={12} tileSize={22} />)}
                      <span className="sr-only">{p.sourceTypes.length} source types</span>
                    </span>
                  ) : (
                    <span className="pj-mcard__stat">No sources</span>
                  )}
                  <span className="pj-mcard__stat"><FileText aria-hidden="true" />{p.counts.documents.toLocaleString()}<span className="sr-only"> documents</span></span>
                  <span className="pj-mcard__stat"><Brain aria-hidden="true" />{p.counts.memories.toLocaleString()}<span className="sr-only"> memories</span></span>
                  <span className="pj-mcard__ago">{ago(p.lastActivityAt)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : view === "table" ? (
        <div className="ui-table-wrap pj-table-wrap">
          <table className="ui-table pj-table">
            <thead>
              <tr>
                <th scope="col">Project</th>
                <th scope="col">Status</th>
                <th scope="col">Owner</th>
                <th scope="col">Sources</th>
                <th scope="col" className="pj-num">Knowledge</th>
                <th scope="col">Timeline</th>
                <th scope="col">Last activity</th>
                <th scope="col" className="pj-actions"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {paged.pageRows.map(p => (
                <tr key={p.id} className="pj-tr">
                  <td>
                    <div className="pj-ident">
                      <ProjectTile p={p} />
                      <div>
                        <Link href={`/dashboard/projects/${p.id}`} className="pj-name pj-row-link">{p.name}</Link>
                        <span className="pj-sub">{[p.key, p.team?.name].filter(Boolean).join(" · ") || "No team"}</span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div className="pj-status-cell">
                      <StatusBadge tone={STATUS_TONE[p.status]} dot>{STATUS_LABEL[p.status]}</StatusBadge>
                      {phaseLabel(p.phase) && <span className="pj-sub">{phaseLabel(p.phase)}</span>}
                    </div>
                  </td>
                  <td><Owner p={p} /></td>
                  <td><SourceChips types={p.sourceTypes} /></td>
                  <td className="pj-num">
                    <span className="pj-know">
                      <span><b>{p.counts.memories.toLocaleString()}</b> {p.counts.memories === 1 ? "memory" : "memories"}</span>
                      <span className="pj-sub">{p.counts.documents.toLocaleString()} {p.counts.documents === 1 ? "document" : "documents"}</span>
                    </span>
                  </td>
                  <td><Timeline p={p} /></td>
                  <td className="pj-nowrap"><span className="pj-sub">{ago(p.lastActivityAt)}</span></td>
                  <td className="pj-actions">
                    {canManage && (
                      <button
                        type="button"
                        className="ui-icon-btn ui-icon-btn--sm pj-edit-btn"
                        aria-label={`Edit ${p.name}`}
                        onClick={() => setModal({ open: true, project: p })}
                      >
                        <Pencil size={14} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="pj-grid" aria-label="Projects">
          {paged.pageRows.map(p => (
            <li key={p.id}>
              <Link href={`/dashboard/projects/${p.id}`} className="pj-card fx-spotlight fx-spotlight--border" onPointerMove={trackSpotlight}>
                <div className="pj-card__head">
                  <div className="pj-ident">
                    <ProjectTile p={p} />
                    <div>
                      <span className="pj-name">{p.name}</span>
                      <span className="pj-sub">{[phaseLabel(p.phase), p.team?.name].filter(Boolean).join(" · ") || "No team"}</span>
                    </div>
                  </div>
                  <StatusBadge tone={STATUS_TONE[p.status]} dot>{STATUS_LABEL[p.status]}</StatusBadge>
                </div>
                <p className="pj-card__desc">{p.description || "No description yet."}</p>
                <Timeline p={p} wide />
                <div className="pj-card__stats">
                  <div className="pj-card__stat"><b>{p.counts.documents.toLocaleString()}</b><span>Documents</span></div>
                  <div className="pj-card__stat"><b>{p.counts.memories.toLocaleString()}</b><span>Memories</span></div>
                  <div className="pj-card__stat"><b>{(p.counts.links ?? 0).toLocaleString()}</b><span>Linked</span></div>
                </div>
                <div className="pj-card__foot">
                  <Owner p={p} />
                  <SourceChips types={p.sourceTypes} max={4} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {!loading && !error && visible.length > 0 && <Pagination {...paged.pagination} noun="projects" />}

      {!compact && !loading && !error && projects.length > 0 && (
        <ProjectsOverview projects={projects} counts={counts} onFilter={setFilter} />
      )}

      <ProjectFormModal
        open={modal.open}
        project={modal.project}
        onClose={() => setModal({ open: false, project: null })}
        onSaved={saved => {
          const wasNew = !modal.project;
          setModal({ open: false, project: null });
          toast.success(wasNew ? "Project created" : "Project updated");
          if (wasNew) router.push(`/dashboard/projects/${saved.id}`);
          else load();
        }}
      />
    </div>
  );
}
