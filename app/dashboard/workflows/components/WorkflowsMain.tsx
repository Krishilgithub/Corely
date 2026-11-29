"use client";

import { useMemo, useState } from "react";
import { ClipboardCheck, FileEdit, GitBranch, Info, LayoutGrid, List, Loader2, MoreHorizontal, Pencil, Plus, Trash2, Users, Zap, FilterX } from "lucide-react";
import { useIsCompact } from "@/lib/mobile";
import { ActionSheet, ChipRow } from "@/app/dashboard/components/mobile/ActionSheet";
import { PageHeader } from "@/components/ui/page-header";
import { KpiTile } from "@/components/ui/kpi-tile";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { WorkflowIcon } from "./icons";
import { STATUS_LABEL, STATUS_TONE, TRIGGER_LABEL, type TriggerType, type WorkflowItem, type WorkflowStatus } from "./types";

type Tab = "all" | WorkflowStatus;

interface WorkflowsMainProps {
  workflows: WorkflowItem[];
  canManage: boolean;
  busyId: string | null;
  onNew: () => void;
  onEdit: (wf: WorkflowItem) => void;
  onLogRun: (wf: WorkflowItem) => void;
  onDelete: (wf: WorkflowItem) => void;
}

export default function WorkflowsMain({ workflows, canManage, busyId, onNew, onEdit, onLogRun, onDelete }: WorkflowsMainProps) {
  const [tab, setTab] = useState<Tab>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");
  const [selectedTrigger, setSelectedTrigger] = useState("all");
  const [selectedOwner, setSelectedOwner] = useState("all");
  const compact = useIsCompact();
  const [sheetFor, setSheetFor] = useState<WorkflowItem | null>(null);

  const stats = useMemo(() => ({
    total: workflows.length,
    ready: workflows.filter((w) => w.status === "Active").length,
    drafts: workflows.filter((w) => w.status === "Draft").length,
    logged: workflows.reduce((n, w) => n + w.executions, 0),
  }), [workflows]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: workflows.length };
    for (const w of workflows) c[w.status] = (c[w.status] ?? 0) + 1;
    return c;
  }, [workflows]);

  const ownerFilterOptions = useMemo(
    () => Array.from(new Set(workflows.map((w) => w.ownerName).filter(Boolean))).sort().map((name) => ({ value: name, label: name })),
    [workflows]
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return workflows.filter((wf) => {
      if (tab !== "all" && wf.status !== tab) return false;
      if (selectedTrigger !== "all" && wf.triggerType !== selectedTrigger) return false;
      if (selectedOwner !== "all" && wf.ownerName !== selectedOwner) return false;
      if (!q) return true;
      return [wf.title, wf.desc, wf.triggerDesc, wf.ownerName].some((v) => v?.toLowerCase().includes(q));
    });
  }, [workflows, tab, selectedTrigger, selectedOwner, searchQuery]);

  const clearFilters = () => {
    setTab("all");
    setSearchQuery("");
    setSelectedTrigger("all");
    setSelectedOwner("all");
  };

  const lastLogged = (wf: WorkflowItem) => (wf.executions > 0 && wf.lastRun && wf.lastRun !== "—" ? `${wf.lastRun} ${wf.lastRunTime}`.trim() : "Never");

  const rowActions = (wf: WorkflowItem) =>
    canManage && (
      <div className="wf-row-actions">
        <button
          type="button"
          className="ui-icon-btn ui-icon-btn--sm"
          onClick={() => onLogRun(wf)}
          disabled={busyId === wf.id}
          aria-label={`Log a manual run of ${wf.title}`}
          title="Log a manual run"
        >
          {busyId === wf.id ? <Loader2 size={14} className="animate-spin" /> : <ClipboardCheck size={14} />}
        </button>
        <button type="button" className="ui-icon-btn ui-icon-btn--sm" onClick={() => onEdit(wf)} aria-label={`Edit ${wf.title}`} title="Edit">
          <Pencil size={14} />
        </button>
        <button
          type="button"
          className="ui-icon-btn ui-icon-btn--sm wf-delete-btn"
          onClick={() => onDelete(wf)}
          aria-label={`Delete ${wf.title}`}
          title="Delete"
        >
          <Trash2 size={14} />
        </button>
      </div>
    );

  const empty = workflows.length === 0 ? (
    <EmptyState
      icon={<GitBranch />}
      title="No workflows yet"
      description="Write down an automation your team wants: what should start it and what it should do. Start from a template or from scratch."
      action={canManage && (
        <button type="button" className="ui-btn ui-btn--primary" onClick={onNew}>
          <Plus /> New workflow
        </button>
      )}
    />
  ) : (
    <EmptyState
      compact
      icon={<GitBranch />}
      title="No workflows match"
      description="Try another status, trigger, owner or search."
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
        title={
          <span className="wf-title">
            Automations <span className="ui-badge ui-badge--neutral">Preview</span>
          </span>
        }
        subtitle="Plan the workflows your team wants Corely to automate across Notion, Google Drive, Gmail, GitHub, Slack and Linear."
        actions={canManage && (
          <button type="button" className="ui-btn ui-btn--primary" onClick={onNew}>
            <Plus size={16} /> New workflow
          </button>
        )}
      />

      <div className="wf-notice" role="note">
        <Info size={16} aria-hidden="true" />
        <div className="wf-min0">
          <div className="wf-notice__title">Workflows are saved definitions. They don&apos;t run yet.</div>
          {compact ? (
            <p className="wf-notice__text">Corely doesn&apos;t fire triggers or act in your tools. Describe automations here and log manual runs.</p>
          ) : (
            <p className="wf-notice__text">
              Corely doesn&apos;t fire triggers or take actions in your tools today. Use this page to describe the automations you want,
              agree on them with your team, and keep a log when someone carries one out by hand.
            </p>
          )}
        </div>
      </div>

      <div className="wf-kpi-grid">
        <KpiTile tone="accent" icon={<GitBranch />} value={stats.total} label="Definitions" />
        <KpiTile icon={<ClipboardCheck />} value={stats.ready} label="Ready" />
        <KpiTile icon={<FileEdit />} value={stats.drafts} label="Drafts" />
        <KpiTile icon={<Users />} value={stats.logged.toLocaleString()} label={compact ? "Runs logged" : "Manual runs logged"} />
      </div>

      {compact && (
        <ChipRow<Tab>
          label="Filter by status"
          value={tab}
          onChange={setTab}
          chips={[
            { value: "all", label: "All", count: counts.all ?? 0 },
            ...(["Draft", "Active", "Inactive"] as WorkflowStatus[]).map((s) => ({ value: s, label: STATUS_LABEL[s], count: counts[s] ?? 0 })),
          ]}
        />
      )}

      <div className="wf-table-card">
        <FilterToolbar
          className="wf-toolbar"
          leading={compact ? undefined : (
            <SegmentedControl<Tab>
              label="Filter by status"
              size="sm"
              value={tab}
              onChange={setTab}
              segments={[
                { value: "all", label: "All", count: counts.all ?? 0 },
                ...(["Draft", "Active", "Inactive"] as WorkflowStatus[]).map((s) => ({ value: s, label: STATUS_LABEL[s], count: counts[s] ?? 0 })),
              ]}
            />
          )}
          search={{ value: searchQuery, onChange: setSearchQuery, placeholder: "Search workflows" }}
          filters={[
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
              id: "owner",
              label: "Owner",
              icon: <Users size={14} />,
              options: ownerFilterOptions,
              value: selectedOwner,
              onChange: setSelectedOwner,
              emptyValue: "all",
            },
          ]}
          actions={compact ? undefined : (
            <SegmentedControl
              label="View"
              size="sm"
              value={viewMode}
              onChange={setViewMode}
              segments={[
                { value: "list", label: <span className="sr-only">List view</span>, icon: <List size={16} aria-hidden="true" /> },
                { value: "grid", label: <span className="sr-only">Card view</span>, icon: <LayoutGrid size={16} aria-hidden="true" /> },
              ]}
            />
          )}
        />

        {filtered.length === 0 ? (
          compact ? <div className="ui-card">{empty}</div> : empty
        ) : compact ? (
          <ul className="wf-mlist" aria-label="Workflows">
            {filtered.map((wf) => {
              const body = (
                <>
                  <span className="wf-mcard__head">
                    <span className="wf-icon-box" aria-hidden="true">
                      <WorkflowIcon name={wf.icon} size={18} />
                    </span>
                    <span className="wf-mcard__id">
                      <span className="wf-mcard__title">{wf.title}</span>
                      <span className="wf-cell-desc">{wf.ownerName}</span>
                    </span>
                    <StatusBadge tone={STATUS_TONE[wf.status]} dot>{STATUS_LABEL[wf.status] ?? wf.status}</StatusBadge>
                  </span>
                  {wf.desc && <span className="wf-mcard__desc">{wf.desc}</span>}
                  <span className="wf-mcard__foot">
                    <span className="wf-mcard__trigger">
                      <WorkflowIcon name={wf.triggerIcon} size={13} />
                      <span>{wf.triggerDesc || TRIGGER_LABEL[wf.triggerType]}</span>
                    </span>
                    <span className="wf-mcard__log">{wf.executions > 0 ? `${wf.executions} logged` : "No runs logged"}</span>
                    {canManage && (busyId === wf.id ? <Loader2 size={16} className="animate-spin wf-mcard__more" /> : <MoreHorizontal size={18} className="wf-mcard__more" aria-hidden="true" />)}
                  </span>
                </>
              );
              return (
                <li key={wf.id}>
                  {canManage ? (
                    <button
                      type="button"
                      className="wf-mcard wf-mcard--action press"
                      onClick={() => setSheetFor(wf)}
                      disabled={busyId === wf.id}
                      aria-haspopup="dialog"
                      aria-label={`${wf.title}, ${STATUS_LABEL[wf.status] ?? wf.status}. Actions`}
                    >
                      {body}
                    </button>
                  ) : (
                    <div className="wf-mcard">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : viewMode === "list" ? (
          <div className="ui-table-wrap wf-table-wrap">
            <table className="ui-table wf-table">
              <thead>
                <tr>
                  <th scope="col">Workflow</th>
                  <th scope="col" className="wf-col-trigger">Trigger</th>
                  <th scope="col" className="wf-col-status">Status</th>
                  <th scope="col" className="wf-col-owner">Owner</th>
                  <th scope="col" className="wf-col-log">Last logged run</th>
                  {canManage && <th scope="col" className="wf-col-actions"><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              <tbody>
                {filtered.map((wf) => (
                  <tr key={wf.id}>
                    <td className="wf-col-main">
                      <div className="wf-cell-flex">
                        <div className="wf-icon-box" aria-hidden="true">
                          <WorkflowIcon name={wf.icon} />
                        </div>
                        <div className="wf-min0">
                          <div className="wf-cell-title">{wf.title}</div>
                          {wf.desc && <div className="wf-cell-desc wf-clamp">{wf.desc}</div>}
                          {/* On phones the trigger and status columns are hidden; show them here instead. */}
                          <div className="wf-cell-mobile">
                            <StatusBadge tone={STATUS_TONE[wf.status]} dot>{STATUS_LABEL[wf.status]}</StatusBadge>
                            <span className="wf-cell-desc">{wf.triggerDesc}</span>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="wf-col-trigger">
                      <div className="wf-trigger-icon">
                        <WorkflowIcon name={wf.triggerIcon} size={14} /> {TRIGGER_LABEL[wf.triggerType] ?? wf.triggerType}
                      </div>
                      <div className="wf-cell-desc">{wf.triggerDesc}</div>
                    </td>
                    <td className="wf-col-status">
                      <StatusBadge tone={STATUS_TONE[wf.status]} dot>{STATUS_LABEL[wf.status] ?? wf.status}</StatusBadge>
                    </td>
                    <td className="wf-col-owner">
                      <span className="wf-owner">
                        <span className="wf-avatar" aria-hidden="true">{wf.owner}</span>
                        <span className="wf-cell-desc">{wf.ownerName}</span>
                      </span>
                    </td>
                    <td className="wf-col-log wf-nowrap">
                      <div>{lastLogged(wf)}</div>
                      {wf.executions > 0 && <div className="wf-cell-desc">{wf.executions} logged</div>}
                    </td>
                    {canManage && <td className="wf-col-actions">{rowActions(wf)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <ul className="wf-grid-layout">
            {filtered.map((wf) => (
              <li key={wf.id} className="wf-grid-card">
                <div className="wf-grid-card-header">
                  <div className="wf-grid-card-icon-title">
                    <div className="wf-icon-box" aria-hidden="true">
                      <WorkflowIcon name={wf.icon} size={18} />
                    </div>
                    <h3 className="wf-cell-title wf-min0">{wf.title}</h3>
                  </div>
                  <StatusBadge tone={STATUS_TONE[wf.status]} dot>{STATUS_LABEL[wf.status] ?? wf.status}</StatusBadge>
                </div>

                {wf.desc && <p className="wf-grid-card-desc">{wf.desc}</p>}

                <dl className="wf-grid-card-meta">
                  <div className="wf-grid-meta-row">
                    <dt>Trigger</dt>
                    <dd>
                      <WorkflowIcon name={wf.triggerIcon} size={12} />
                      {wf.triggerDesc}
                    </dd>
                  </div>
                  <div className="wf-grid-meta-row">
                    <dt>Owner</dt>
                    <dd>{wf.ownerName}</dd>
                  </div>
                  <div className="wf-grid-meta-row">
                    <dt>Last logged run</dt>
                    <dd>{lastLogged(wf)}</dd>
                  </div>
                </dl>

                {canManage && <div className="wf-grid-card-foot">{rowActions(wf)}</div>}
              </li>
            ))}
          </ul>
        )}
      </div>

      {compact && canManage && (
        <ActionSheet
          open={sheetFor !== null}
          onClose={() => setSheetFor(null)}
          title={sheetFor?.title ?? "Workflow"}
          description={sheetFor ? `Last logged run: ${lastLogged(sheetFor)}` : undefined}
          actions={
            sheetFor
              ? [
                  { label: "Log a manual run", hint: "Someone carried it out by hand", icon: ClipboardCheck, tone: "green", onSelect: () => onLogRun(sheetFor) },
                  { label: "Edit", icon: Pencil, tone: "blue", onSelect: () => onEdit(sheetFor) },
                  { label: "Delete", icon: Trash2, tone: "red", destructive: true, onSelect: () => onDelete(sheetFor) },
                ]
              : []
          }
        />
      )}
    </div>
  );
}
