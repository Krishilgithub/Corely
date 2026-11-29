"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/ui/feedback";
import { useConfirm } from "@/components/ui/confirm";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { useRefreshHandler } from "@/lib/mobile";
import { useAuth } from "../../../lib/auth-context";
import WorkflowsMain from "./WorkflowsMain";
import WorkflowsRightSidebar, { type WorkflowTemplate } from "./WorkflowsRightSidebar";
import { WorkflowFormDialog, type PersonOption } from "./WorkflowFormDialog";
import type { ActivityItem, WorkflowDraft, WorkflowItem } from "./types";
import "../workflows.css";

const BLANK: WorkflowDraft = {
  title: "",
  desc: "",
  icon: "GitBranch",
  triggerType: "Schedule",
  triggerDesc: "",
  status: "Draft",
};

type Member = { id: string; name: string | null; email: string };

export default function WorkflowsLayout() {
  const { user, hasPermission } = useAuth();
  // Workflows reuse the project permissions (see WorkflowPermissions in lib/rbac.ts).
  const canManage = hasPermission("projects:manage");
  const confirm = useConfirm();

  const [workflows, setWorkflows] = useState<WorkflowItem[]>([]);
  const [activityLogs, setActivityLogs] = useState<ActivityItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [form, setForm] = useState<{ open: boolean; mode: "create" | "edit"; initial: WorkflowDraft; id: string | null }>({
    open: false,
    mode: "create",
    initial: BLANK,
    id: null,
  });

  const fetchWorkflows = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await apiFetch<{ workflows: WorkflowItem[]; activities: ActivityItem[] }>("/api/workflows");
      setWorkflows(data.workflows ?? []);
      setActivityLogs(data.activities ?? []);
    } catch (err) {
      setLoadError(errorMessage(err, "Couldn't load workflows."));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => { fetchWorkflows(); }, [fetchWorkflows]);
  useRefreshHandler(fetchWorkflows);

  // People in the workspace, for the owner picker. Only needed by people who can edit.
  useEffect(() => {
    if (!canManage) return;
    apiFetch<{ members: Member[] }>("/api/projects/options")
      .then((d) => setMembers(d.members ?? []))
      .catch(() => setMembers([]));
  }, [canManage]);

  const people = useMemo<PersonOption[]>(() => {
    const list: Member[] = members.length > 0 ? members : user?.id ? [{ id: user.id, name: user.name ?? null, email: user.email ?? "" }] : [];
    return list.map((p) => {
      const name = p.name || p.email || "Unknown";
      return { value: p.id, name, label: `${name}${p.id === user?.id ? " (you)" : ""}` };
    });
  }, [members, user]);

  const retry = () => {
    setIsLoading(true);
    fetchWorkflows();
  };

  const openCreate = (initial: WorkflowDraft = BLANK) => setForm({ open: true, mode: "create", initial, id: null });

  const openEdit = (wf: WorkflowItem) =>
    setForm({
      open: true,
      mode: "edit",
      id: wf.id,
      initial: {
        title: wf.title,
        desc: wf.desc,
        icon: wf.icon,
        triggerType: wf.triggerType,
        triggerDesc: wf.triggerDesc,
        status: wf.status,
        owner: wf.owner,
        ownerName: wf.ownerName,
      },
    });

  const applyTemplate = (tpl: WorkflowTemplate) =>
    openCreate({ ...BLANK, title: tpl.title, desc: tpl.desc, icon: tpl.icon, triggerType: tpl.triggerType, triggerDesc: tpl.triggerDesc });

  const submitForm = async (draft: WorkflowDraft): Promise<boolean> => {
    try {
      if (form.mode === "create") {
        const { workflow } = await apiFetch<{ workflow: WorkflowItem }>("/api/workflows", { method: "POST", json: draft });
        setWorkflows((prev) => [workflow, ...prev]);
        toast.success(`Saved "${workflow.title}"`, { description: "It's a definition only. Nothing will run." });
      } else if (form.id) {
        const { workflow } = await apiFetch<{ workflow: WorkflowItem | null }>(`/api/workflows/${form.id}`, { method: "PATCH", json: draft });
        if (workflow) setWorkflows((prev) => prev.map((w) => (w.id === workflow.id ? workflow : w)));
        else fetchWorkflows();
        toast.success(`Updated "${draft.title}"`);
      }
      return true;
    } catch (err) {
      toast.error(form.mode === "create" ? "Couldn't save the workflow" : "Couldn't update the workflow", { description: errorMessage(err) });
      return false;
    }
  };

  const handleDelete = async (wf: WorkflowItem) => {
    const ok = await confirm({
      title: `Delete "${wf.title}"?`,
      description: "The definition and its run log are removed for everyone in your workspace. This can't be undone.",
      confirmLabel: "Delete workflow",
      tone: "danger",
    });
    if (!ok) return;
    setBusyId(wf.id);
    try {
      await apiFetch(`/api/workflows/${wf.id}`, { method: "DELETE" });
      setWorkflows((prev) => prev.filter((w) => w.id !== wf.id));
      setActivityLogs((prev) => prev.filter((log) => log.workflowId !== wf.id));
      toast.success(`Deleted "${wf.title}"`);
    } catch (err) {
      toast.error("Couldn't delete the workflow", { description: errorMessage(err) });
    } finally {
      setBusyId(null);
    }
  };

  // Records that someone carried the workflow out by hand. Corely runs nothing.
  const handleLogRun = async (wf: WorkflowItem) => {
    const ok = await confirm({
      title: `Log a manual run of "${wf.title}"?`,
      description: "Use this when someone carried the workflow out by hand. It adds an entry to the run log. Corely doesn't run anything.",
      confirmLabel: "Log run",
    });
    if (!ok) return;
    setBusyId(wf.id);
    try {
      const data = await apiFetch<{ activity: ActivityItem; workflow: WorkflowItem | null }>(`/api/workflows/${wf.id}/run`, { method: "POST" });
      if (data.workflow) setWorkflows((prev) => prev.map((w) => (w.id === wf.id ? data.workflow! : w)));
      if (data.activity) setActivityLogs((prev) => [data.activity, ...prev].slice(0, 20));
      toast.success("Manual run logged", { description: wf.title });
    } catch (err) {
      toast.error("Couldn't log the run", { description: errorMessage(err) });
    } finally {
      setBusyId(null);
    }
  };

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
        <ErrorState title="Couldn't load workflows" message={loadError} onRetry={retry} />
      </div>
    );
  }

  return (
    <div className="wf-page-grid">
      <WorkflowsMain
        workflows={workflows}
        canManage={canManage}
        busyId={busyId}
        onNew={() => openCreate()}
        onEdit={openEdit}
        onLogRun={handleLogRun}
        onDelete={handleDelete}
      />
      <WorkflowsRightSidebar activityLogs={activityLogs} canManage={canManage} onUseTemplate={applyTemplate} />

      <WorkflowFormDialog
        open={form.open}
        mode={form.mode}
        initial={form.initial}
        people={people}
        defaultOwnerId={user?.id ?? ""}
        onClose={() => setForm((f) => ({ ...f, open: false }))}
        onSubmit={submitForm}
      />
    </div>
  );
}
