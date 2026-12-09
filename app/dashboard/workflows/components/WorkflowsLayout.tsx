"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { ErrorState } from "@/components/ui/feedback";
import { useConfirm } from "@/components/ui/confirm";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import WorkflowsMain from "./WorkflowsMain";
import WorkflowsRightSidebar from "./WorkflowsRightSidebar";
import { TemplateGallery } from "./TemplateGallery";
import type { WorkflowTemplate } from "@/lib/workflows/templates";
import { WorkflowBuilder } from "./WorkflowBuilder";
import { RunHistory } from "./RunHistory";
import { refreshPendingApprovals, usePendingApprovals } from "../../approvals/use-pending-approvals";
import {
  BLANK_DRAFT,
  type ActionInfo,
  type EventInfo,
  type RecentRun,
  type WorkflowDraft,
  type WorkflowImpact,
  type WorkflowItem,
  type WorkflowPermissionsInfo,
} from "./types";
import "../workflows.css";
import "../builder.css";
import "../automations-value.css";

const NO_PERMS: WorkflowPermissionsInfo = { manage: false, run: false, approve: false, autoApprove: false };

const NO_IMPACT: WorkflowImpact = { days: 30, runs: 0, succeeded: 0, failed: 0, actions: 0, minutesSaved: 0 };

const toBody = (d: WorkflowDraft) => ({
  title: d.title,
  desc: d.desc,
  icon: d.icon,
  enabled: d.enabled,
  trigger: d.trigger,
  definition: { steps: d.steps, ...(d.minutesSaved !== undefined ? { minutesSaved: d.minutesSaved } : {}) },
});

function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

type DraftResponse =
  | { source: "ai" | "template"; draft: WorkflowDraft; explanation: string }
  | { source: "none"; draft: null; explanation: string };

export default function WorkflowsLayout() {
  const confirm = useConfirm();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const pending = usePendingApprovals();

  const [workflows, setWorkflows] = useState<WorkflowItem[]>([]);
  const [recentRuns, setRecentRuns] = useState<RecentRun[]>([]);
  const [impact, setImpact] = useState<WorkflowImpact>(NO_IMPACT);
  const [permissions, setPermissions] = useState<WorkflowPermissionsInfo>(NO_PERMS);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [actions, setActions] = useState<ActionInfo[]>([]);
  const [events, setEvents] = useState<EventInfo[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [builder, setBuilder] = useState<{ open: boolean; mode: "create" | "edit"; initial: WorkflowDraft; id: string | null; notice?: string | null }>({
    open: false,
    mode: "create",
    initial: BLANK_DRAFT,
    id: null,
  });

  const historyId = params.get("workflow");
  const historyRunId = params.get("run");
  const historyFor = useMemo(() => workflows.find((w) => w.id === historyId) ?? null, [workflows, historyId]);

  const fetchAll = useCallback(async () => {
    setLoadError(null);
    try {
      const [data, catalog] = await Promise.all([
        apiFetch<{ workflows: WorkflowItem[]; recentRuns: RecentRun[]; impact: WorkflowImpact; permissions: WorkflowPermissionsInfo; currentUserId: string }>("/api/workflows"),
        apiFetch<{ actions: ActionInfo[]; events: EventInfo[] }>("/api/workflows/actions"),
      ]);
      setWorkflows(data.workflows ?? []);
      setRecentRuns(data.recentRuns ?? []);
      setImpact(data.impact ?? NO_IMPACT);
      setPermissions(data.permissions ?? NO_PERMS);
      setCurrentUserId(data.currentUserId ?? null);
      setActions(catalog.actions ?? []);
      setEvents(catalog.events ?? []);
    } catch (err) {
      setLoadError(errorMessage(err, "Couldn't load workflows."));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);
  useRefreshHandler(fetchAll);

  const setQuery = (next: Record<string, string | null>) => {
    const q = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v) q.set(k, v);
      else q.delete(k);
    }
    const s = q.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };

  const openCreate = (initial: WorkflowDraft = BLANK_DRAFT, notice: string | null = null) => setBuilder({ open: true, mode: "create", initial, id: null, notice });
  const openEdit = (wf: WorkflowItem) =>
    setBuilder({
      open: true,
      mode: "edit",
      id: wf.id,
      initial: { title: wf.title, desc: wf.desc, icon: wf.icon, enabled: wf.enabled, trigger: wf.trigger, steps: wf.definition.steps, minutesSaved: wf.definition.minutesSaved },
    });
  const applyTemplate = (tpl: WorkflowTemplate) => {
    const t = tpl.draft.trigger;
    const trigger: WorkflowDraft["trigger"] =
      t.type === "schedule" ? { type: "schedule", cron: t.cron ?? "0 9 * * 1", timezone: browserTimeZone() } : t.type === "event" ? { type: "event", event: t.event ?? "", filters: t.filters ?? [] } : { type: "manual" };
    openCreate({
      title: tpl.draft.title,
      desc: tpl.draft.desc,
      icon: tpl.draft.icon,
      trigger,
      enabled: false,
      steps: tpl.draft.steps.map((s) => ({ ...s, config: { ...s.config } })),
      minutesSaved: tpl.draft.minutesSaved,
    });
  };

  /** "Describe an automation": draft from a sentence, then review it in the builder. */
  const draftFromSentence = async (sentence: string): Promise<boolean> => {
    try {
      const res = await apiFetch<DraftResponse>("/api/workflows/draft", { method: "POST", json: { sentence, timezone: browserTimeZone() } });
      if (!res.draft) {
        toast.info("No draft this time", { description: res.explanation });
        return false;
      }
      openCreate({ ...res.draft, enabled: false }, `${res.explanation} It stays off until you turn it on.`);
      return true;
    } catch (err) {
      toast.error("Couldn't draft that", { description: errorMessage(err) });
      return false;
    }
  };

  const upsert = (wf: WorkflowItem) => setWorkflows((prev) => (prev.some((w) => w.id === wf.id) ? prev.map((w) => (w.id === wf.id ? wf : w)) : [wf, ...prev]));

  const submit = async (draft: WorkflowDraft): Promise<boolean> => {
    try {
      if (builder.mode === "create") {
        const { workflow } = await apiFetch<{ workflow: WorkflowItem }>("/api/workflows", { method: "POST", json: toBody(draft) });
        upsert(workflow);
        toast.success(`Created "${workflow.title}"`, { description: workflow.enabled ? workflow.triggerSummary : "It's off until you turn it on. You can test it from Run history." });
      } else if (builder.id) {
        const { workflow, ownerChanged } = await apiFetch<{ workflow: WorkflowItem; ownerChanged: boolean }>(`/api/workflows/${builder.id}`, { method: "PATCH", json: toBody(draft) });
        upsert(workflow);
        toast.success(`Saved "${workflow.title}"`, { description: ownerChanged ? "You're now its owner: it runs as you." : undefined });
      }
      return true;
    } catch (err) {
      toast.error("Couldn't save the workflow", { description: errorMessage(err) });
      return false;
    }
  };

  const toggle = async (wf: WorkflowItem, enabled: boolean) => {
    setBusyId(wf.id);
    try {
      const { workflow } = await apiFetch<{ workflow: WorkflowItem }>(`/api/workflows/${wf.id}`, { method: "PATCH", json: { enabled } });
      upsert(workflow);
      toast.success(enabled ? `Turned on "${wf.title}"` : `Turned off "${wf.title}"`);
    } catch (err) {
      toast.error("Couldn't change the workflow", { description: errorMessage(err) });
    } finally {
      setBusyId(null);
    }
  };

  const run = async (wf: WorkflowItem) => {
    setBusyId(wf.id);
    try {
      const data = await apiFetch<{ run: { id: string } }>(`/api/workflows/${wf.id}/run`, { method: "POST", json: {} });
      toast.success(`Started "${wf.title}"`, { description: "Follow it in Run history.", action: { label: "Open", onClick: () => setQuery({ workflow: wf.id, run: data.run.id }) } });
      setTimeout(() => {
        fetchAll();
        refreshPendingApprovals();
      }, 2500);
    } catch (err) {
      toast.error("Couldn't start the workflow", { description: errorMessage(err) });
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (wf: WorkflowItem) => {
    const ok = await confirm({
      title: `Delete "${wf.title}"?`,
      description: "The workflow, its run history and any approvals it is waiting on are removed for everyone. This can't be undone.",
      confirmLabel: "Delete workflow",
      tone: "danger",
    });
    if (!ok) return;
    setBusyId(wf.id);
    try {
      await apiFetch(`/api/workflows/${wf.id}`, { method: "DELETE" });
      setWorkflows((prev) => prev.filter((w) => w.id !== wf.id));
      setRecentRuns((prev) => prev.filter((r) => r.workflowId !== wf.id));
      refreshPendingApprovals();
      toast.success(`Deleted "${wf.title}"`);
    } catch (err) {
      toast.error("Couldn't delete the workflow", { description: errorMessage(err) });
    } finally {
      setBusyId(null);
    }
  };

  const editing = builder.id ? workflows.find((w) => w.id === builder.id) : undefined;
  const workflowOptions = workflows.filter((w) => w.id !== builder.id).map((w) => ({ value: w.id, label: w.title }));

  if (isLoading) {
    return (
      <div className="wf-loading" aria-label="Loading workflows">
        <div className="wf-loading__col">
          <div className="ui-skeleton wf-skel-header" />
          <div className="ui-skeleton wf-skel-notice" />
          <div className="ui-skeleton wf-skel-table" />
        </div>
        <div className="wf-loading__col">
          <div className="ui-skeleton wf-skel-side" />
          <div className="ui-skeleton wf-skel-side wf-skel-side--tall" />
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="ui-card">
        <ErrorState
          title="Couldn't load workflows"
          message={loadError}
          onRetry={() => {
            setIsLoading(true);
            fetchAll();
          }}
        />
      </div>
    );
  }

  return (
    <div className="wf-page-grid">
      <WorkflowsMain
        workflows={workflows}
        impact={impact}
        pendingApprovals={pending}
        permissions={permissions}
        busyId={busyId}
        footer={permissions.manage ? <TemplateGallery actions={actions} onUse={applyTemplate} /> : null}
        onNew={() => openCreate()}
        onDraft={draftFromSentence}
        onEdit={openEdit}
        onRun={run}
        onHistory={(wf, runId) => setQuery({ workflow: wf.id, run: runId ?? null })}
        onToggle={toggle}
        onDelete={remove}
      />
      <WorkflowsRightSidebar
        recentRuns={recentRuns}
        onOpenRun={(r) => setQuery({ workflow: r.workflowId, run: r.id })}
      />

      {permissions.manage && (
        <WorkflowBuilder
          open={builder.open}
          mode={builder.mode}
          initial={builder.initial}
          actions={actions}
          events={events}
          permissions={permissions}
          workflowOptions={workflowOptions}
          ownerName={editing?.ownerName}
          isOwner={!editing || editing.ownerId === currentUserId}
          notice={builder.notice}
          onClose={() => setBuilder((b) => ({ ...b, open: false }))}
          onSubmit={submit}
        />
      )}

      <RunHistory
        workflow={historyFor}
        open={Boolean(historyFor)}
        canRun={permissions.run}
        initialRunId={historyRunId}
        onClose={() => setQuery({ workflow: null, run: null })}
        onChanged={() => {
          fetchAll();
          refreshPendingApprovals();
        }}
      />
    </div>
  );
}
