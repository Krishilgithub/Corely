"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { format, formatDistanceToNow } from "date-fns";
import {
  ArrowLeft, Pencil, Trash2, LayoutDashboard, Link2, User, Users, Calendar, FileText, Brain, Inbox, Loader2, Archive, ArchiveRestore, MessageSquare, CheckCircle2,
} from "lucide-react";
import { toast } from "sonner";
import { useConfirm } from "@/components/ui/confirm";
import { ErrorState } from "@/components/ui/feedback";
import { ApiError, apiFetch, errorMessage } from "@/lib/client-api";
import { useIsCompact, useRefreshHandler } from "@/lib/mobile";
import { TopBarActions } from "../../components/mobile/TopBarActions";
import { useAuth } from "../../../lib/auth-context";
import { StatTile } from "@/components/ui/stat-tile";
import { PageHeader } from "@/components/ui/page-header";
import { AuroraBackground } from "@/components/ui/fx";
import { Avatar } from "../../teams/components/AvatarStack";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { AnimatedTabs } from "@/components/ui/animated-tabs";
import { Gauge } from "@/components/ui/gauge";
import { ActivityHeatmap } from "@/components/ui/activity-heatmap";
import ProjectFormModal from "../components/ProjectFormModal";
import ProjectSources from "../components/ProjectSources";
import ProjectMemory from "../components/ProjectMemory";
import ProjectAsk from "../components/ProjectAsk";
import ProjectHighlights from "../components/ProjectHighlights";
import { ActionSheet, MoreButton } from "@/app/dashboard/components/mobile/ActionSheet";
import { UrlParamSync, initialUrlParam } from "@/app/dashboard/components/UrlParamSync";
import { STATUS_LABEL, STATUS_TONE, PHASES, projectInitials, projectTimeline, personName, type ProjectDetail } from "../types";
import "../projects.css";

type Tab = "overview" | "memory" | "ask" | "sources";
const TABS: Tab[] = ["overview", "memory", "ask", "sources"];

const fmtDate = (v: string | null) => (v ? format(new Date(v), "d MMM yyyy") : "Not set");

export default function ProjectDetailPage() {
  const { id } = useParams() as { id: string };
  const router = useRouter();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("projects:manage");
  const confirm = useConfirm();
  const compact = useIsCompact();
  const [sheetOpen, setSheetOpen] = useState(false);

  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; notFound: boolean } | null>(null);
  // ?tab= opens a section (the KPI tiles link to them). The tabs only render after the project has
  // loaded in the browser, so reading the address for the first state can't upset hydration.
  const [tab, setTab] = useState<Tab>(() => initialUrlParam("tab", TABS, "overview"));
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<"archive" | "delete" | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  // After the first successful load, a failed refresh keeps the page and shows a toast.
  const loaded = useRef(false);
  const load = useCallback(async () => {
    try {
      setProject(await apiFetch<ProjectDetail>(`/api/projects/${id}`));
      loaded.current = true;
      setRefreshKey(k => k + 1);
      setError(null);
    } catch (err) {
      if (loaded.current && !(err instanceof ApiError && err.status === 404)) {
        toast.error("Couldn't refresh this project", { description: errorMessage(err) });
        return;
      }
      setError({
        message: errorMessage(err, "Couldn't load this project."),
        notFound: err instanceof ApiError && err.status === 404,
      });
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);
  useRefreshHandler(load);

  const retry = () => {
    setLoading(true);
    load();
  };

  const archive = async () => {
    if (!project) return;
    const restoring = project.status === "archived";
    if (!restoring) {
      const ok = await confirm({
        title: `Archive ${project.name}?`,
        description: "The project moves to Archived and drops out of the active list. Its sources, documents and memory are kept, and you can restore it at any time.",
        confirmLabel: "Archive project",
      });
      if (!ok) return;
    }
    setBusy("archive");
    try {
      await apiFetch(`/api/projects/${id}`, { method: "PATCH", json: { status: restoring ? "active" : "archived" } });
      toast.success(restoring ? "Project restored" : "Project archived");
      load();
    } catch (err) {
      toast.error(restoring ? "Couldn't restore the project" : "Couldn't archive the project", { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!project) return;
    const ok = await confirm({
      title: `Delete ${project.name}?`,
      description: "This removes the project, its source links and its project memories. Your documents stay in Noviant. This can't be undone.",
      confirmLabel: "Delete project",
      tone: "danger",
    });
    if (!ok) return;
    setBusy("delete");
    try {
      await apiFetch(`/api/projects/${id}`, { method: "DELETE" });
      toast.success(`Deleted ${project.name}`);
      router.push("/dashboard/projects");
    } catch (err) {
      toast.error("Couldn't delete the project", { description: errorMessage(err) });
      setBusy(null);
    }
  };

  if (loading) {
    return (
      <div className="db-content">
        <div className="ui-skeleton pj-skel-back" />
        <div className="ui-skeleton pj-skel-row" />
        <div className="pj-kpis">{[0, 1, 2, 3].map(i => <div key={i} className="ui-skeleton pj-skel-kpi" />)}</div>
      </div>
    );
  }

  if (error || !project) {
    return (
      <div className="db-content">
        <Link href="/dashboard/projects" className="ui-btn ui-btn--ghost pj-back"><ArrowLeft /> Back to projects</Link>
        <div className="ui-card">
          {error && !error.notFound ? (
            <ErrorState title="Couldn't load this project" message={error.message} onRetry={retry} />
          ) : (
            <EmptyState icon={<Inbox />} title="Project not found" description="It may have been deleted, or you may not have access to it." />
          )}
        </div>
      </div>
    );
  }

  const phaseLabel = PHASES.find(p => p.value === project.phase)?.label;
  const timeline = projectTimeline(project);
  const timelineText = timeline.kind === "none" ? null : `${timeline.overdue ? "Overdue since" : "Due"} ${format(timeline.target, "d MMM yyyy")}`;

  const here = `/dashboard/projects/${project.id}`;

  return (
    <div className="db-content">
      <UrlParamSync name="tab" value={tab} onChange={setTab} values={TABS} defaultValue="overview" />
      <section className="pj-hero">
        {!compact && <AuroraBackground variant="grid" pattern="dots" focus="top" />}
        <PageHeader
          className="pj-hero__header"
          breadcrumbs={compact ? undefined : [{ label: "Projects", href: "/dashboard/projects" }, { label: project.name }]}
          icon={<span className="pj-tile pj-tile--hero" aria-hidden="true">{projectInitials(project)}</span>}
          title={project.name}
          description={
            <span className="pj-meta">
              <StatusBadge tone={STATUS_TONE[project.status]} dot>{STATUS_LABEL[project.status]}</StatusBadge>
              {phaseLabel && <span className="ui-badge ui-badge--neutral">{phaseLabel}</span>}
              {project.key && <span className="ui-badge ui-badge--neutral pj-key">{project.key}</span>}
              <span className="pj-meta__sep" aria-hidden="true" />
              {project.owner ? (
                <span className="pj-meta__person"><Avatar person={project.owner} size="sm" /> {personName(project.owner)}</span>
              ) : (
                <span className="pj-sub"><User /> No owner</span>
              )}
              {project.team && <span className="pj-sub"><Users /> {project.team.name}</span>}
              {timelineText && <span className="pj-sub"><Calendar /> {timelineText}</span>}
            </span>
          }
          actions={canManage && !compact ? (
            <>
              <button type="button" className="ui-btn ui-btn--secondary" onClick={archive} disabled={busy !== null}>
                {busy === "archive" ? <Loader2 className="animate-spin" /> : project.status === "archived" ? <ArchiveRestore /> : <Archive />}
                {project.status === "archived" ? "Restore" : "Archive"}
              </button>
              <button type="button" className="ui-btn ui-btn--secondary" onClick={() => setEditing(true)} disabled={busy !== null}>
                <Pencil /> Edit
              </button>
              <button type="button" className="ui-btn ui-btn--secondary pj-danger-btn" onClick={remove} disabled={busy !== null} aria-label="Delete project" title="Delete project">
                {busy === "delete" ? <Loader2 className="animate-spin" /> : <Trash2 />}
              </button>
            </>
          ) : undefined}
        >
          <AnimatedTabs<Tab>
            label="Project sections"
            variant={compact ? "pill" : "underline"}
            className="pj-tabs"
            value={tab}
            onChange={setTab}
            items={[
              { value: "overview", label: "Overview", icon: <LayoutDashboard /> },
              { value: "memory", label: "Memory", icon: <Brain />, badge: <span className="ui-badge ui-badge--neutral">{project.counts.memories}</span> },
              { value: "ask", label: "Ask", icon: <MessageSquare /> },
              {
                value: "sources",
                label: "Sources",
                icon: <Link2 />,
                badge: project.counts.suggestions > 0
                  ? <span className="ui-badge ui-badge--accent" title="Documents to review">{project.counts.suggestions}</span>
                  : <span className="ui-badge ui-badge--neutral">{project.links.length}</span>,
              },
            ]}
          />
        </PageHeader>
        {canManage && compact && (
          <TopBarActions>
            <MoreButton label="Project actions" onClick={() => setSheetOpen(true)} />
          </TopBarActions>
        )}
      </section>

      {tab === "overview" && (
        <>
          <div className="pj-kpis">
            <StatTile icon={<FileText />} label="Documents" value={project.counts.documents} note={`${(project.counts.unread ?? 0).toLocaleString()} not read yet`} href={`${here}?tab=sources&docs=confirmed`} />
            <StatTile icon={<CheckCircle2 />} well="neutral" label={compact ? "Decisions" : "Decisions recorded"} value={project.counts.byType?.decision ?? 0} note="From project memory" href={`${here}?tab=memory&type=decision`} />
            <StatTile icon={<Link2 />} well="neutral" label="Linked sources" value={project.links.length} note={project.counts.suggestions > 0 ? `${project.counts.suggestions} suggestions to review` : "Channels, folders and repos"} noteTone={project.counts.suggestions > 0 ? "warning" : "neutral"} href={`${here}?tab=sources`} />
            <StatTile
              icon={<Calendar />}
              well="neutral"
              label="Last activity"
              value={project.lastActivityAt ? formatDistanceToNow(new Date(project.lastActivityAt), { addSuffix: false }) : "None yet"}
              note={project.lastActivityAt ? format(new Date(project.lastActivityAt), "d MMM yyyy") : "No updates recorded"}
              // The Activity heatmap further down this tab shows each day's updates.
              href="#pj-activity"
            />
          </div>

          <ProjectHighlights projectId={project.id} refreshKey={refreshKey} onOpenMemory={() => setTab("memory")} />

          <div className="pj-insight-row">
            <div className="ui-card pj-gauge-card">
              <div className="ui-card-header"><span className="type-heading">Memory coverage</span></div>
              <div className="ui-card-body pj-gauge-body">
                <Gauge
                  value={project.counts.documents ? Math.round(((project.counts.documents - (project.counts.unread ?? 0)) / project.counts.documents) * 100) : 0}
                  caption={project.counts.documents
                    ? `${project.counts.documents - (project.counts.unread ?? 0)} of ${project.counts.documents} documents read`
                    : "No documents yet"}
                />
              </div>
            </div>
            <div className="ui-card pj-anchor" id="pj-activity">
              <div className="ui-card-header">
                <div>
                  <div className="type-heading">Activity</div>
                  <div className="type-caption">Documents updated and memories recorded each day.</div>
                </div>
              </div>
              <div className="ui-card-body">
                <ActivityHeatmap data={project.activity ?? []} unit="update" />
              </div>
            </div>
          </div>

          <div className="pj-two-col">
            <div className="ui-card">
              <div className="ui-card-header"><span className="type-heading">About this project</span></div>
              <div className="ui-card-body">
                <p className="pj-prose">{project.description || "No description yet. Add one so Noviant can find content about this project more accurately."}</p>
              </div>
            </div>
            <div className="ui-card">
              <div className="ui-card-header"><span className="type-heading">Details</span></div>
              <div className="ui-card-body">
                <dl className="pj-dl">
                  <dt>Owner</dt><dd>{personName(project.owner)}</dd>
                  <dt>Team</dt><dd>{project.team?.name ?? "No team"}</dd>
                  <dt>Start</dt><dd>{fmtDate(project.startDate)}</dd>
                  <dt>Target</dt><dd>{fmtDate(project.targetDate)}</dd>
                  <dt>Other names</dt><dd>{project.aliases.length ? project.aliases.join(", ") : "None"}</dd>
                  <dt>Created</dt><dd>{fmtDate(project.createdAt)}</dd>
                </dl>
              </div>
            </div>
          </div>
        </>
      )}

      {tab === "memory" && <ProjectMemory projectId={project.id} canManage={canManage} onChanged={load} />}

      {tab === "ask" && <ProjectAsk projectId={project.id} projectName={project.name} />}

      {tab === "sources" && (
        <ProjectSources projectId={project.id} links={project.links} canManage={canManage} onChanged={load} />
      )}

      {canManage && compact && (
        <ActionSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          title={project.name}
          actions={[
            { label: "Edit project", icon: Pencil, tone: "blue", onSelect: () => setEditing(true) },
            project.status === "archived"
              ? { label: "Restore project", hint: "Move it back to Active", icon: ArchiveRestore, tone: "green", onSelect: archive }
              : { label: "Archive project", hint: "Keeps its sources and memory", icon: Archive, tone: "amber", onSelect: archive },
            { label: "Delete project", icon: Trash2, tone: "red", destructive: true, onSelect: remove },
          ]}
        />
      )}

      <ProjectFormModal
        open={editing}
        project={project}
        onClose={() => setEditing(false)}
        onSaved={() => { setEditing(false); toast.success("Project updated"); load(); }}
      />
    </div>
  );
}
