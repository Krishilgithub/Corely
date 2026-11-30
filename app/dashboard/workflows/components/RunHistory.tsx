"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import { Check, ChevronDown, ChevronRight, Loader2, Play, RotateCcw, Square } from "lucide-react";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/dialog";
import { StatusBadge } from "@/components/ui/status-badge";
import { ErrorState } from "@/components/ui/feedback";
import { apiFetch, errorMessage } from "@/lib/client-api";
import { ACTIVE_RUN, RUN_STATUS_LABEL, RUN_STATUS_TONE, STEP_STATUS_LABEL, type RunItem, type StepStatus, type WorkflowItem } from "./types";

const STEP_TONE: Record<StepStatus, "success" | "warning" | "error" | "neutral" | "info"> = {
  pending: "neutral",
  running: "info",
  waiting_approval: "warning",
  needs_attention: "warning",
  succeeded: "success",
  failed: "error",
  skipped: "neutral",
};

function Json({ value }: { value: unknown }) {
  if (value === null || value === undefined || (typeof value === "object" && Object.keys(value as object).length === 0)) return <span className="type-caption">—</span>;
  const text = JSON.stringify(value, null, 2);
  return <pre className="wfr-json">{text.length > 4000 ? `${text.slice(0, 4000)}\n…` : text}</pre>;
}

/** Run history for one workflow: runs, step-by-step input/output/errors, test run and cancel. */
export function RunHistory({
  workflow,
  open,
  canRun,
  initialRunId,
  onClose,
  onChanged,
}: {
  workflow: WorkflowItem | null;
  open: boolean;
  canRun: boolean;
  initialRunId?: string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [runs, setRuns] = useState<RunItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(initialRunId ?? null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!workflow) return;
    try {
      const data = await apiFetch<{ runs: RunItem[] }>(`/api/workflows/${workflow.id}/runs`);
      setRuns(data.runs);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Couldn't load runs."));
    }
  }, [workflow]);

  useEffect(() => {
    if (!open) return;
    setRuns(null);
    setExpanded(initialRunId ?? null);
    load();
  }, [open, load, initialRunId]);

  // Refresh while something is in progress.
  const active = runs?.some((r) => ACTIVE_RUN.includes(r.status));
  useEffect(() => {
    if (!open || !active) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [open, active, load]);

  const testRun = async () => {
    if (!workflow) return;
    setBusy("run");
    try {
      const data = await apiFetch<{ run: { id: string } }>(`/api/workflows/${workflow.id}/run`, { method: "POST", json: {} });
      setExpanded(data.run.id);
      toast.success("Run started", { description: "Steps that need approval will wait in Approvals." });
      await load();
      onChanged();
    } catch (err) {
      toast.error("Couldn't start the run", { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  const cancel = async (run: RunItem) => {
    setBusy(run.id);
    try {
      await apiFetch(`/api/workflows/runs/${run.id}/cancel`, { method: "POST" });
      toast.success("Run canceled");
      await load();
      onChanged();
    } catch (err) {
      toast.error("Couldn't cancel the run", { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  // A step whose outside call may or may not have happened: the person checked the tool.
  const resolveStep = async (run: RunItem, stepId: string, resolution: "done" | "retry") => {
    setBusy(`${stepId}:${resolution}`);
    try {
      await apiFetch(`/api/workflows/runs/${run.id}/steps/${stepId}`, { method: "POST", json: { resolution } });
      toast.success(resolution === "done" ? "Marked as done" : "Retrying the step", { description: "The run continues." });
      await load();
      onChanged();
    } catch (err) {
      toast.error("Couldn't update the step", { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title={workflow ? `Runs · ${workflow.title}` : "Runs"}
      description={workflow ? `Runs as ${workflow.ownerName}. ${workflow.triggerSummary}.` : undefined}
      footer={
        canRun && workflow ? (
          <button type="button" className="ui-btn ui-btn--primary" onClick={testRun} disabled={busy === "run" || workflow.definition.steps.length === 0}>
            {busy === "run" ? <Loader2 className="animate-spin" /> : <Play />} Test run
          </button>
        ) : undefined
      }
    >
      {error ? (
        <ErrorState title="Couldn't load runs" message={error} onRetry={load} />
      ) : runs === null ? (
        <div className="wfr-loading">
          <div className="ui-skeleton wfr-skel" />
          <div className="ui-skeleton wfr-skel" />
        </div>
      ) : runs.length === 0 ? (
        <p className="type-caption wfr-empty">No runs yet.{canRun ? " Use Test run to try it now." : ""}</p>
      ) : (
        <ul className="wfr-list">
          {runs.map((run) => {
            const isOpen = expanded === run.id;
            return (
              <li key={run.id} className="wfr-run">
                <button type="button" className="wfr-run__head" aria-expanded={isOpen} onClick={() => setExpanded(isOpen ? null : run.id)}>
                  {isOpen ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                  <StatusBadge tone={RUN_STATUS_TONE[run.status]} dot>
                    {RUN_STATUS_LABEL[run.status] ?? run.status}
                  </StatusBadge>
                  <span className="wfr-run__meta">
                    {run.trigger === "manual" ? `By ${run.createdByName ?? "someone"}` : run.trigger === "schedule" ? "Scheduled" : run.trigger === "event" ? "Event" : run.trigger}
                    {" · "}
                    <time dateTime={run.createdAt}>{formatDistanceToNow(new Date(run.createdAt), { addSuffix: true })}</time>
                  </span>
                </button>
                {isOpen && (
                  <div className="wfr-run__body">
                    {run.error && <div className="wfb-note wfb-note--warn">{run.error}</div>}
                    {run.status === "waiting_approval" && (
                      <div className="wfb-note">
                        Waiting for an approver.{" "}
                        {run.approvals.filter((a) => a.status === "pending").map((a) => (
                          <Link key={a.id} className="wfb-link" href={`/dashboard/approvals?id=${a.id}`}>
                            Open the approval
                          </Link>
                        ))}
                      </div>
                    )}
                    <ol className="wfr-steps">
                      {run.steps.map((step) => (
                        <li key={step.id} className="wfr-step">
                          <div className="wfr-step__head">
                            <span className="wfr-step__name">{step.name || step.label}</span>
                            <code className="type-caption">{step.key}</code>
                            <StatusBadge tone={STEP_TONE[step.status]}>{STEP_STATUS_LABEL[step.status] ?? step.status}</StatusBadge>
                          </div>
                          {step.error && <p className="wf-field-error">{step.error}</p>}
                          {step.status === "needs_attention" && run.status === "needs_attention" && canRun && (
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 6 }}>
                              <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => resolveStep(run, step.id, "done")} disabled={busy !== null}>
                                {busy === `${step.id}:done` ? <Loader2 className="animate-spin" /> : <Check />} It happened: mark as done
                              </button>
                              <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => resolveStep(run, step.id, "retry")} disabled={busy !== null}>
                                {busy === `${step.id}:retry` ? <Loader2 className="animate-spin" /> : <RotateCcw />} It didn&apos;t: retry
                              </button>
                            </div>
                          )}
                          {(step.status !== "pending" && step.status !== "skipped") || step.output ? (
                            <details className="wfr-details">
                              <summary>Input and output</summary>
                              <div className="wfr-io">
                                <div>
                                  <div className="wf-form-label">Input</div>
                                  <Json value={step.input} />
                                </div>
                                <div>
                                  <div className="wf-form-label">Output</div>
                                  <Json value={step.output} />
                                </div>
                              </div>
                            </details>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                    {canRun && ACTIVE_RUN.includes(run.status) && (
                      <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => cancel(run)} disabled={busy === run.id}>
                        {busy === run.id ? <Loader2 className="animate-spin" /> : <Square />} Cancel run
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
