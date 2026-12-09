/**
 * Shared helpers for the workflow and approval routes: error mapping and the shapes returned to the UI.
 * Validation of what a workflow may contain lives in lib/workflows/save.ts and lib/workflows/definition.ts.
 */
import type { Approval, Workflow, WorkflowRun, WorkflowRunStep } from "@prisma/client";
import { errorResponse } from "@/lib/api-response";
import { readDefinition, readTrigger } from "@/lib/workflows/definition";
import { describeCron } from "@/lib/workflows/cron";
import { estimateMinutesPerRun, minutesPerRun } from "@/lib/workflows/impact";
import { readRunInput, WorkflowLimitError, WorkflowNotFoundError } from "@/lib/workflows/engine";
import { WorkflowSaveError } from "@/lib/workflows/save";
import { ApprovalError } from "@/lib/workflows/approvals";
import { getAction } from "@/lib/actions/registry";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Map thrown errors to API responses. Never echoes unexpected error text. */
export function routeError(error: unknown, label: string) {
  if (error instanceof Error) {
    if (error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    if (error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof WorkflowSaveError || error instanceof ApprovalError) return errorResponse(error.message, error.status);
    if (error instanceof WorkflowNotFoundError) return errorResponse("Workflow not found", 404);
    if (error instanceof WorkflowLimitError) return errorResponse(error.message, 429);
  }
  console.error(`${label} error:`, error instanceof Error ? error.name : "error");
  return errorResponse("Internal Server Error", 500);
}

export function triggerSummary(trigger: unknown): string {
  const t = readTrigger(trigger);
  if (t.type === "schedule") return describeCron(t.cron, t.timezone);
  if (t.type === "event") return `When: ${t.event}${t.filters?.length ? ` (${t.filters.length} filter${t.filters.length === 1 ? "" : "s"})` : ""}`;
  return "Started by hand";
}

export function serializeWorkflow(
  wf: Workflow,
  extra: {
    ownerName?: string | null;
    lastRunStatus?: string | null;
    lastRunAt?: Date | null;
    /** Newest first. */
    recentRuns?: Array<{ id: string; status: string; at: string; error: string | null }>;
    /** Last 30 days. */
    stats?: { runs: number; succeeded: number; failed: number; minutesSaved: number };
  } = {}
) {
  const definition = readDefinition(wf.definition);
  return {
    id: wf.id,
    title: wf.title,
    desc: wf.desc,
    icon: wf.icon,
    enabled: wf.enabled,
    status: wf.status,
    trigger: readTrigger(wf.trigger),
    triggerSummary: triggerSummary(wf.trigger),
    definition,
    minutesPerRun: minutesPerRun(definition),
    estimatedMinutesPerRun: estimateMinutesPerRun(definition),
    recentRuns: extra.recentRuns ?? [],
    stats: extra.stats ?? { runs: 0, succeeded: 0, failed: 0, minutesSaved: 0 },
    nextRunAt: wf.nextRunAt?.toISOString() ?? null,
    executions: wf.executions,
    ownerId: wf.createdById,
    ownerName: extra.ownerName ?? wf.ownerName,
    owner: wf.owner,
    lastRunStatus: extra.lastRunStatus ?? null,
    lastRunAt: extra.lastRunAt?.toISOString() ?? null,
    createdAt: wf.createdAt.toISOString(),
    updatedAt: wf.updatedAt.toISOString(),
  };
}

export function serializeStep(step: WorkflowRunStep) {
  return {
    id: step.id,
    key: step.stepKey,
    type: step.type,
    label: getAction(step.type)?.label ?? step.type,
    status: step.status,
    input: step.input,
    output: step.output,
    error: step.error,
    startedAt: step.startedAt?.toISOString() ?? null,
    finishedAt: step.finishedAt?.toISOString() ?? null,
  };
}

export function serializeApproval(a: Approval, extra: { workflowTitle?: string | null; workflowId?: string | null; requestedByName?: string | null; decidedByName?: string | null; canDecide?: boolean } = {}) {
  const action = getAction(a.actionType);
  return {
    id: a.id,
    kind: a.runId ? "workflow" : "ask",
    runId: a.runId,
    stepId: a.stepId,
    chatMessageId: a.chatMessageId,
    actionType: a.actionType,
    actionLabel: action?.label ?? a.actionType,
    provider: action?.provider ?? a.actionType.split(".")[0],
    summary: a.summary,
    payload: a.payload,
    status: a.status,
    reason: a.reason,
    result: a.result,
    requestedById: a.requestedById,
    requestedByName: extra.requestedByName ?? null,
    decidedById: a.decidedById,
    decidedByName: extra.decidedByName ?? null,
    decidedAt: a.decidedAt?.toISOString() ?? null,
    expiresAt: a.expiresAt?.toISOString() ?? null,
    createdAt: a.createdAt.toISOString(),
    workflowId: extra.workflowId ?? null,
    workflowTitle: extra.workflowTitle ?? null,
    canDecide: extra.canDecide ?? false,
  };
}

/** A run with its steps in definition order (step rows carry no position of their own). */
export function serializeRun(run: WorkflowRun & { steps: WorkflowRunStep[]; approvals?: Approval[] }, extra: { createdByName?: string | null } = {}) {
  const input = readRunInput(run.input);
  const order = new Map(input.steps.map((s, i) => [s.key, i]));
  const steps = [...run.steps].sort((a, b) => (order.get(a.stepKey) ?? 99) - (order.get(b.stepKey) ?? 99));
  return {
    id: run.id,
    workflowId: run.workflowId,
    status: run.status,
    trigger: run.trigger,
    triggerPayload: input.trigger,
    error: run.error,
    output: run.output,
    createdById: run.createdById,
    createdByName: extra.createdByName ?? null,
    createdAt: run.createdAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
    steps: steps.map((s) => ({ ...serializeStep(s), name: input.steps.find((d) => d.key === s.stepKey)?.name ?? null })),
    approvals: (run.approvals ?? []).map((a) => ({ id: a.id, stepId: a.stepId, status: a.status, summary: a.summary })),
  };
}
