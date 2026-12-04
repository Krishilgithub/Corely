"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import { ArrowRight, CheckCircle2, FilterX, GitBranch, History, Loader2, MoreHorizontal, Pencil, Play, Plus, Power, ShieldCheck, Trash2, Zap } from "lucide-react";
import { useIsCompact } from "@/lib/mobile";
import { ActionSheet, ChipRow } from "@/app/dashboard/components/mobile/ActionSheet";
import { PageHeader } from "@/components/ui/page-header";
import { StatTile } from "@/components/ui/stat-tile";
import { Avatar } from "../../teams/components/AvatarStack";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { Pagination, Switch } from "@/components/ui/feedback";
import { usePagedList } from "@/components/ui/use-paged-list";
import { UrlParamSync, initialUrlParam } from "../../components/UrlParamSync";
import { StepGlyph, WorkflowIcon, stepProvider } from "./icons";
import { RUN_STATUS_LABEL, RUN_STATUS_TONE, TRIGGER_ICON, TRIGGER_LABEL, type RunStatus, type TriggerType, type WorkflowItem, type WorkflowPermissionsInfo } from "./types";

type Tab = "all" | "on" | "off";
// Address values (?state= ?trigger= ?lastRun=): the KPI tiles link to the list filtered by them.
const TABS: Tab[] = ["all", "on", "off"];
const TRIGGERS = ["all", ...Object.keys(TRIGGER_LABEL)];
const LAST_RUN = ["", "failed"];

interface WorkflowsMainProps {
  workflows: WorkflowItem[];
  permissions: WorkflowPermissionsInfo;
  busyId: string | null;
  onNew: () => void;
  onEdit: (wf: WorkflowItem) => void;
  onRun: (wf: WorkflowItem) => void;
  onHistory: (wf: WorkflowItem) => void;
  onToggle: (wf: WorkflowItem, enabled: boolean) => void;
  onDelete: (wf: WorkflowItem) => void;
}

function lastRunText(wf: WorkflowItem) {
  return wf.lastRunAt ? formatDistanceToNow(new Date(wf.lastRunAt), { addSuffix: true }) : "Never";
}

function LastRun({ wf }: { wf: WorkflowItem }) {
  if (!wf.lastRunStatus) return <span className="wf-cell-desc">Never run</span>;
  const status = wf.lastRunStatus as RunStatus;
  return (
    <span className="wf-lastrun">
      <StatusBadge tone={RUN_STATUS_TONE[status] ?? "neutral"} dot>{RUN_STATUS_LABEL[status] ?? status}</StatusBadge>
      <span className="wf-cell-desc">{lastRunText(wf)}</span>
    </span>
  );
}

/** Trigger → steps at a glance: the trigger chip, then one tile per step (tool logo or glyph). */
function FlowSummary({ wf }: { wf: WorkflowItem }) {
  const steps = wf.definition.steps;
  const shown = steps.slice(0, 4);
  const rest = steps.length - shown.length;
  const providers = Array.from(new Set(steps.map((s) => stepProvider(s.type))));
  return (
    <div className="wf-flow">
      <span className="wf-flow__trigger" data-trigger={wf.trigger.type}>
        <WorkflowIcon name={TRIGGER_ICON[wf.trigger.type]} size={13} />
        {TRIGGER_LABEL[wf.trigger.type]}
      </span>
      <ArrowRight className="wf-flow__arrow" size={13} aria-hidden="true" />
      {steps.length === 0 ? (
        <span className="wf-cell-desc">No steps yet</span>
      ) : (
        <span className="wf-flow__steps" aria-label={`${steps.length} step${steps.length === 1 ? "" : "s"}: ${providers.join(", ")}`}>
          {shown.map((s) => (
            <StepGlyph key={s.key} type={s.type} size={24} />
          ))}
          {rest > 0 && <span className="wf-flow__more">+{rest}</span>}
        </span>
      )}
    </div>
  );
}

export default function WorkflowsMain({ workflows, permissions, busyId, onNew, onEdit, onRun, onHistory, onToggle, onDelete }: WorkflowsMainProps) {
  // Mounts once the workflows have loaded in the browser, so the first state can come from the address.
  const [tab, setTab] = useState<Tab>(() => initialUrlParam("state", TABS, "all"));
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTrigger, setSelectedTrigger] = useState(() => initialUrlParam("trigger", TRIGGERS, "all"));
  const [lastRun, setLastRun] = useState(() => initialUrlParam("lastRun", LAST_RUN, ""));
  const compact = useIsCompact();
  const [sheetFor, setSheetFor] = useState<WorkflowItem | null>(null);

  const stats = useMemo(
    () => ({
      total: workflows.length,
      on: workflows.filter((w) => w.enabled).length,
      runs: workflows.reduce((n, w) => n + w.executions, 0),
      failing: workflows.filter((w) => w.lastRunStatus === "failed").length,
    }),
    [workflows]
  );

  const counts = { all: workflows.length, on: stats.on, off: workflows.length - stats.on };

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return workflows.filter((wf) => {
      if (tab === "on" && !wf.enabled) return false;
      if (tab === "off" && wf.enabled) return false;
      if (selectedTrigger !== "all" && wf.trigger.type !== selectedTrigger) return false;
      if (lastRun === "failed" && wf.lastRunStatus !== "failed") return false;
      if (!q) return true;
      return [wf.title, wf.desc, wf.triggerSummary, wf.ownerName].some((v) => v?.toLowerCase().includes(q));
    });
  }, [workflows, tab, selectedTrigger, lastRun, searchQuery]);

  const paged = usePagedList(filtered, { resetKey: `${tab}|${selectedTrigger}|${lastRun}|${searchQuery}` });

  const clearFilters = () => {
    setTab("all");
    setSearchQuery("");
    setSelectedTrigger("all");
    setLastRun("");
  };

  // "Finished runs": one workflow's Run history when only one has run, else the Recent runs card.
  const ran = workflows.filter((w) => w.executions > 0);
  const runsHref = ran.length === 1 ? `/dashboard/workflows?workflow=${encodeURIComponent(ran[0].id)}` : "#wf-recent-runs";

  const rowActions = (wf: WorkflowItem) => (
    <div className="wf-row-actions">
      {permissions.run && (
        <button type="button" className="ui-icon-btn ui-icon-btn--sm" onClick={() => onRun(wf)} disabled={busyId === wf.id || wf.definition.steps.length === 0} aria-label={`Run ${wf.title} now`} title="Run now">
          {busyId === wf.id ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
        </button>
      )}
      <button type="button" className="ui-icon-btn ui-icon-btn--sm" onClick={() => onHistory(wf)} aria-label={`Run history of ${wf.title}`} title="Run history">
        <History size={14} />
      </button>
      {permissions.manage && (
        <>
          <button type="button" className="ui-icon-btn ui-icon-btn--sm" onClick={() => onEdit(wf)} aria-label={`Edit ${wf.title}`} title="Edit">
            <Pencil size={14} />
          </button>
          <button type="button" className="ui-icon-btn ui-icon-btn--sm wf-delete-btn" onClick={() => onDelete(wf)} aria-label={`Delete ${wf.title}`} title="Delete">
            <Trash2 size={14} />
          </button>
        </>
      )}
    </div>
  );

  const empty =
    workflows.length === 0 ? (
      <EmptyState
        icon={<GitBranch />}
        title="No workflows yet"
        description="Automate work across your tools: summarise what changed, post updates to Slack, file Linear issues. Start from a template or from scratch."
        action={
          permissions.manage && (
            <button type="button" className="ui-btn ui-btn--primary" onClick={onNew}>
              <Plus /> New workflow
            </button>
          )
        }
      />
    ) : (
      <EmptyState
        compact
        icon={<GitBranch />}
        title="No workflows match"
        description="Try another filter or search."
        action={
          <button type="button" className="ui-btn ui-btn--secondary" onClick={clearFilters}>
            <FilterX /> Clear filters
          </button>
        }
      />
    );

  return (
    <div className="wf-main">
      <PageHeader
        title="Automations"
        subtitle="Workflows that run on a schedule or when something happens, and act in Slack, Linear, email and Corely."
        actions={
          permissions.manage && (
            <button type="button" className="ui-btn ui-btn--primary" onClick={onNew}>
              <Plus size={16} /> New workflow
            </button>
          )
        }
      />

      <div className="wf-notice" role="note">
        <span className="wf-notice__icon" aria-hidden="true">
          <ShieldCheck size={16} />
        </span>
        <div className="wf-min0">
          <div className="wf-notice__title">Workflows run as their owner and ask before acting in other tools.</div>
          {!compact && (
            <p className="wf-notice__text">
              A workflow only reads what its owner can read. Posting to Slack, creating Linear issues, sending email and HTTP calls wait in{" "}
              <Link href="/dashboard/approvals">Approvals</Link> until someone approves them, unless a workspace admin turned approval off for that step.
            </p>
          )}
        </div>
      </div>

      <div className="wf-kpi-grid">
        <StatTile icon={<GitBranch />} value={stats.total} label="Workflows" note={compact ? undefined : `${counts.off} turned off`} href="/dashboard/workflows" />
        <StatTile icon={<Power />} well="neutral" value={stats.on} label="Turned on" note={compact ? undefined : "Run on their trigger"} href="/dashboard/workflows?state=on" />
        <StatTile icon={<CheckCircle2 />} well="neutral" value={stats.runs} label="Finished runs" note={compact ? undefined : "All time, every workflow"} href={runsHref} />
        <StatTile
          icon={<Zap />}
          well={stats.failing > 0 ? "warning" : "neutral"}
          value={stats.failing}
          label={compact ? "Failing" : "Last run failed"}
          note={compact ? undefined : stats.failing > 0 ? "Open Run history to see why" : "No failing workflows"}
          noteTone={stats.failing > 0 ? "error" : "neutral"}
          href="/dashboard/workflows?lastRun=failed"
        />
      </div>
      <UrlParamSync name="state" value={tab} onChange={setTab} values={TABS} defaultValue="all" />
      <UrlParamSync name="trigger" value={selectedTrigger} onChange={setSelectedTrigger} values={TRIGGERS} defaultValue="all" />
      <UrlParamSync name="lastRun" value={lastRun} onChange={setLastRun} values={LAST_RUN} defaultValue="" />

      {compact && (
        <ChipRow<Tab>
          label="Filter"
          value={tab}
          onChange={setTab}
          chips={[
            { value: "all", label: "All", count: counts.all },
            { value: "on", label: "On", count: counts.on },
            { value: "off", label: "Off", count: counts.off },
          ]}
        />
      )}

      <div className="wf-table-card">
        <FilterToolbar
          className="wf-toolbar"
          search={{ value: searchQuery, onChange: setSearchQuery, placeholder: "Search workflows" }}
          filters={[
            ...(compact
              ? []
              : [
                  {
                    id: "state",
                    label: "State",
                    options: [
                      { value: "on", label: "On", count: counts.on },
                      { value: "off", label: "Off", count: counts.off },
                    ],
                    value: tab,
                    onChange: (v: string) => setTab(v as Tab),
                    emptyValue: "all",
                  },
                ]),
            {
              id: "trigger",
              label: "Trigger",
              icon: <Zap size={14} />,
              options: (Object.keys(TRIGGER_LABEL) as TriggerType[]).map((t) => ({ value: t, label: TRIGGER_LABEL[t] })),
              value: selectedTrigger,
              onChange: setSelectedTrigger,
              emptyValue: "all",
            },
            {
              id: "lastRun",
              label: "Last run",
              options: [{ value: "failed", label: "Failed" }],
              value: lastRun,
              onChange: setLastRun,
              emptyValue: "",
            },
          ]}
        />

        {filtered.length === 0 ? (
          compact ? <div className="ui-card">{empty}</div> : empty
        ) : compact ? (
          <ul className="wf-mlist" aria-label="Workflows">
            {paged.pageRows.map((wf) => (
              <li key={wf.id}>
                <button type="button" className="wf-mcard wf-mcard--action press" onClick={() => setSheetFor(wf)} aria-haspopup="dialog" aria-label={`${wf.title}, ${wf.enabled ? "on" : "off"}. Actions`}>
                  <span className="wf-mcard__head">
                    <span className="wf-icon-box" aria-hidden="true">
                      <WorkflowIcon name={wf.icon} size={18} />
                    </span>
                    <span className="wf-mcard__id">
                      <span className="wf-mcard__title">{wf.title}</span>
                      <span className="wf-cell-desc">Runs as {wf.ownerName}</span>
                    </span>
                    <StatusBadge tone={wf.enabled ? "success" : "neutral"} dot>
                      {wf.enabled ? "On" : "Off"}
                    </StatusBadge>
                  </span>
                  <span className="wf-mcard__foot">
                    <span className="wf-mcard__trigger">
                      <WorkflowIcon name={TRIGGER_ICON[wf.trigger.type]} size={13} />
                      <span>{wf.triggerSummary}</span>
                    </span>
                    <span className="wf-mcard__log">{wf.lastRunStatus ? `${RUN_STATUS_LABEL[wf.lastRunStatus as RunStatus] ?? wf.lastRunStatus} ${lastRunText(wf)}` : "Never run"}</span>
                    {busyId === wf.id ? <Loader2 size={16} className="animate-spin wf-mcard__more" /> : <MoreHorizontal size={18} className="wf-mcard__more" aria-hidden="true" />}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="ui-table-wrap wf-table-wrap">
            <table className="ui-table wf-table">
              <thead>
                <tr>
                  <th scope="col">Workflow</th>
                  <th scope="col" className="wf-col-trigger">Flow</th>
                  <th scope="col" className="wf-col-status">On</th>
                  <th scope="col" className="wf-col-owner">Runs as</th>
                  <th scope="col" className="wf-col-log">Last run</th>
                  <th scope="col" className="wf-col-actions"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {paged.pageRows.map((wf) => (
                  <tr key={wf.id}>
                    <td className="wf-col-main">
                      <div className="wf-cell-flex">
                        <div className="wf-icon-box" data-on={wf.enabled || undefined} aria-hidden="true">
                          <WorkflowIcon name={wf.icon} />
                        </div>
                        <div className="wf-min0">
                          <div className="wf-cell-title">{wf.title}</div>
                          <div className="wf-cell-desc wf-clamp">{wf.desc || `${wf.definition.steps.length} step${wf.definition.steps.length === 1 ? "" : "s"}`}</div>
                        </div>
                      </div>
                    </td>
                    <td className="wf-col-trigger">
                      <FlowSummary wf={wf} />
                      <div className="wf-cell-desc wf-flow__summary">{wf.triggerSummary}</div>
                    </td>
                    <td className="wf-col-status">
                      <Switch checked={wf.enabled} disabled={!permissions.manage || busyId === wf.id} onCheckedChange={(v) => onToggle(wf, v)} label={`${wf.title} turned on`} />
                    </td>
                    <td className="wf-col-owner">
                      <span className="wf-owner">
                        <Avatar person={{ name: wf.ownerName }} size="sm" />
                        <span className="wf-owner__name">{wf.ownerName}</span>
                      </span>
                    </td>
                    <td className="wf-col-log wf-nowrap">
                      <LastRun wf={wf} />
                    </td>
                    <td className="wf-col-actions">{rowActions(wf)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {filtered.length > 0 && <Pagination {...paged.pagination} noun="workflows" />}
      </div>

      {compact && (
        <ActionSheet
          open={sheetFor !== null}
          onClose={() => setSheetFor(null)}
          title={sheetFor?.title ?? "Workflow"}
          description={sheetFor ? `${sheetFor.triggerSummary} · last run ${lastRunText(sheetFor).toLowerCase()}` : undefined}
          actions={
            sheetFor
              ? [
                  ...(permissions.run && sheetFor.definition.steps.length > 0 ? [{ label: "Run now", icon: Play, tone: "green" as const, onSelect: () => onRun(sheetFor) }] : []),
                  { label: "Run history", icon: History, tone: "blue" as const, onSelect: () => onHistory(sheetFor) },
                  ...(permissions.manage
                    ? [
                        { label: sheetFor.enabled ? "Turn off" : "Turn on", icon: Power, tone: "amber" as const, onSelect: () => onToggle(sheetFor, !sheetFor.enabled) },
                        { label: "Edit", icon: Pencil, tone: "blue" as const, onSelect: () => onEdit(sheetFor) },
                        { label: "Delete", icon: Trash2, tone: "red" as const, destructive: true, onSelect: () => onDelete(sheetFor) },
                      ]
                    : []),
                ]
              : []
          }
        />
      )}
    </div>
  );
}
