/**
 * Approvals (AI-03 / AI-18): nothing acts in an outside tool until a person says yes.
 *
 * Two kinds share the `approvals` table:
 *  - Workflow step approvals (runId set): created when a run reaches a step that needs approval. The
 *    workflow owner and anyone with `workflows:approve` may decide. Approving executes the action AS
 *    THE WORKFLOW OWNER and resumes the run; rejecting cancels the run.
 *  - Ask proposals (runId null): Claude proposed an action in Ask Noviant. Only the person who asked
 *    may confirm it (approverIds = [them]); confirming executes it as them.
 * Pending approvals expire (WORKFLOW_APPROVAL_TTL_HOURS, default 72 h; Ask proposals 24 h).
 * A decision is a compare-and-set on status = 'pending', so an approval runs at most once.
 */
import type { Approval, Workflow } from "@prisma/client";
import { prisma } from "@/lib/db";
import { emitEvent } from "@/lib/events";
import { logAudit } from "@/lib/audit";
import { createNotification } from "@/lib/notifications";
import { enqueue } from "@/lib/jobs/queue";
import { hasPermission, WorkflowPermissions } from "@/lib/rbac";
import { listWorkspaceMembers } from "@/lib/memberships";
import { getAction, validateActionInput } from "@/lib/actions/registry";
import { loadActor } from "@/lib/actions/actor";
import type { ActionActor, AnyActionDefinition } from "@/lib/actions/types";
import { approvalIdempotencyKey, needsAttentionMessage } from "@/lib/actions/idempotency";
import { boundJson, errorText, finishRun, LIMITS, markNeedsAttention, needsHumanCheck, readRunInput, resumeRun, runActionWithRetries } from "./engine";

export const APPROVALS_EXPIRE_JOB = "approvals.expire";
export const APPROVAL_TTL_MS = (Number(process.env.WORKFLOW_APPROVAL_TTL_HOURS) || 72) * 3600_000;
export const PROPOSAL_TTL_MS = 24 * 3600_000;

export class ApprovalError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApprovalError";
    this.status = status;
  }
}

/** The user deciding: a session user (auth()/requirePermission()). */
export interface Decider {
  id: string;
  workspaceId: string;
  name: string | null;
  email: string;
  workspaceRole: { permissions: unknown } | null;
}

function approverIdsOf(approval: Pick<Approval, "approverIds">): string[] {
  return Array.isArray(approval.approverIds) ? (approval.approverIds as unknown[]).filter((x): x is string => typeof x === "string") : [];
}

/** May this user see and decide this approval? */
export function canDecide(user: Decider, approval: Pick<Approval, "workspaceId" | "runId" | "approverIds" | "requestedById">): boolean {
  if (approval.workspaceId !== user.workspaceId) return false;
  const named = approverIdsOf(approval).includes(user.id);
  // Ask proposals belong to the person who asked; nobody else confirms them.
  if (!approval.runId) return named;
  return named || hasPermission(user.workspaceRole?.permissions, WorkflowPermissions.APPROVE);
}

/** Prisma filter: approvals this user may decide (mirror of canDecide). */
export function decidableWhere(user: Decider) {
  const approver = hasPermission(user.workspaceRole?.permissions, WorkflowPermissions.APPROVE);
  return {
    workspaceId: user.workspaceId,
    OR: [
      { approverIds: { array_contains: [user.id] } },
      ...(approver ? [{ runId: { not: null } }] : []),
    ],
  };
}

/** Keep one queued expiry sweep at (or before) `at`. */
export async function scheduleApprovalExpiry(at: Date): Promise<void> {
  const runAt = new Date(Math.max(Date.now() + 5_000, at.getTime() + 1_000));
  const minute = runAt.toISOString().slice(0, 16);
  await enqueue(APPROVALS_EXPIRE_JOB, {}, { runAt, dedupeKey: `${APPROVALS_EXPIRE_JOB}:${minute}`, maxAttempts: 3 }).catch((err) =>
    console.error("[approvals] could not queue expiry:", errorText(err))
  );
}

/** People who should hear about a workflow approval: the owner and active members with workflows:approve. */
async function approverUserIds(workspaceId: string, ownerId: string): Promise<string[]> {
  const members = await listWorkspaceMembers(workspaceId).catch(() => []);
  const ids = members
    .filter((m) => m.status === "active" && hasPermission(m.workspaceRole?.permissions, WorkflowPermissions.APPROVE))
    .map((m) => m.userId);
  return [...new Set([ownerId, ...ids])].slice(0, 50);
}

/** Pause a workflow step behind an approval and tell the approvers. Reuses a pending one for the step. */
export async function createStepApproval(args: {
  workspaceId: string;
  runId: string;
  stepId: string;
  workflow: Pick<Workflow, "id" | "title">;
  owner: ActionActor;
  action: AnyActionDefinition;
  input: Record<string, unknown>;
}): Promise<Approval> {
  const existing = await prisma.approval.findFirst({ where: { stepId: args.stepId, status: "pending" } });
  if (existing) return existing;
  const expiresAt = new Date(Date.now() + APPROVAL_TTL_MS);
  const approval = await prisma.approval.create({
    data: {
      workspaceId: args.workspaceId,
      runId: args.runId,
      stepId: args.stepId,
      actionType: args.action.type,
      summary: args.action.summarize(args.input).slice(0, 1000),
      payload: boundJson(args.input),
      status: "pending",
      requestedById: args.owner.id,
      approverIds: [args.owner.id],
      expiresAt,
    },
  });
  const notify = await approverUserIds(args.workspaceId, args.owner.id);
  for (const userId of notify) {
    await createNotification({
      workspaceId: args.workspaceId,
      userId,
      title: `Approval needed: ${args.workflow.title}`,
      message: approval.summary.slice(0, 300),
      iconType: "CheckCircle2",
      link: `/dashboard/approvals?id=${approval.id}`,
    });
  }
  await scheduleApprovalExpiry(expiresAt);
  return approval;
}

/** An action Claude proposed in Ask Noviant, waiting for the asker to confirm. */
export async function createProposal(args: {
  workspaceId: string;
  requester: ActionActor;
  action: AnyActionDefinition;
  input: Record<string, unknown>;
  chatMessageId?: string | null;
}): Promise<Approval> {
  const expiresAt = new Date(Date.now() + PROPOSAL_TTL_MS);
  const approval = await prisma.approval.create({
    data: {
      workspaceId: args.workspaceId,
      runId: null,
      chatMessageId: args.chatMessageId ?? null,
      actionType: args.action.type,
      summary: args.action.summarize(args.input).slice(0, 1000),
      payload: boundJson(args.input),
      status: "pending",
      requestedById: args.requester.id,
      approverIds: [args.requester.id],
      expiresAt,
    },
  });
  await scheduleApprovalExpiry(expiresAt);
  return approval;
}

export interface DecisionResult {
  approval: Approval;
  /** The action's output when it ran. */
  result?: Record<string, unknown>;
  error?: string;
}

/**
 * Approve (execute) or reject an approval. Throws ApprovalError(404/403/409/422) for the route.
 * `payloadOverride` lets the asker edit an Ask proposal before confirming (validated again).
 */
export async function decideApproval(args: {
  approvalId: string;
  user: Decider;
  decision: "approve" | "reject";
  reason?: string | null;
  payloadOverride?: Record<string, unknown> | null;
  request?: Request | null;
}): Promise<DecisionResult> {
  const { user } = args;
  const approval = await prisma.approval.findFirst({ where: { id: args.approvalId, workspaceId: user.workspaceId } });
  if (!approval || !canDecide(user, approval)) throw new ApprovalError("Approval not found", 404);
  if (approval.status !== "pending") throw new ApprovalError(`This request was already ${approval.status}.`, 409);
  if (approval.expiresAt && approval.expiresAt.getTime() <= Date.now()) {
    await expireOne(approval);
    throw new ApprovalError("This request has expired.", 409);
  }

  const action = getAction(approval.actionType);
  let payload = (approval.payload ?? {}) as Record<string, unknown>;
  if (args.decision === "approve") {
    if (!action) throw new ApprovalError(`Unknown action "${approval.actionType}".`, 422);
    if (args.payloadOverride) {
      if (approval.runId) throw new ApprovalError("Workflow steps can't be edited at approval time.", 422);
      payload = args.payloadOverride;
    }
    const valid = validateActionInput(approval.actionType, payload);
    if (!valid.ok) throw new ApprovalError(valid.error, 422);
    payload = valid.value;
  }

  const reason = args.reason?.trim().slice(0, 500) || null;
  const decided = await prisma.approval.updateMany({
    where: { id: approval.id, status: "pending" },
    data: {
      status: args.decision === "approve" ? "approved" : "rejected",
      decidedById: user.id,
      decidedAt: new Date(),
      reason,
      ...(args.decision === "approve" ? { payload: boundJson(payload), summary: action!.summarize(payload).slice(0, 1000) } : {}),
    },
  });
  if (decided.count === 0) throw new ApprovalError("Someone else decided this request first.", 409);

  await logAudit({
    workspaceId: user.workspaceId,
    userId: user.id,
    action: args.decision === "approve" ? "approval.approve" : "approval.reject",
    targetType: "approval",
    targetId: approval.id,
    details: `${args.decision === "approve" ? "Approved" : "Rejected"}: ${approval.actionType}`,
    metadata: { runId: approval.runId, actionType: approval.actionType, source: approval.runId ? "workflow" : "ask" },
    request: args.request ?? null,
  });

  if (args.decision === "reject") {
    if (approval.runId && approval.stepId) {
      await prisma.workflowRunStep.updateMany({
        where: { id: approval.stepId, status: "waiting_approval" },
        data: { status: "failed", error: `Rejected by ${user.name || user.email}${reason ? `: ${reason}` : ""}`, finishedAt: new Date() },
      });
      await finishRun(approval.runId, "canceled", { error: `An approver rejected “${approval.summary.slice(0, 200)}”.` });
    }
    const final = await prisma.approval.findUniqueOrThrow({ where: { id: approval.id } });
    await emitEvent("approval.decided", { approvalId: approval.id, status: "rejected", actionType: approval.actionType }, { workspaceId: user.workspaceId });
    return { approval: final };
  }

  return executeApproved({ ...approval, payload: payload as Approval["payload"] }, action!, payload, user);
}

async function executeApproved(approval: Approval, action: AnyActionDefinition, payload: Record<string, unknown>, user: Decider): Promise<DecisionResult> {
  // Workflow steps run as the workflow owner; Ask proposals as the person who asked (who is deciding).
  let actor: ActionActor | null = null;
  let workflowId: string | null = null;
  let stepTimeout = LIMITS.defaultStepTimeoutSeconds;
  let continueOnError = false;
  let run: { id: string; workspaceId: string; createdById: string | null; workflow: { id: string; title: string; createdById: string | null } } | null = null;
  let stepRef: { key: string; name?: string } = { key: approval.stepId ?? "step" };
  if (approval.runId) {
    const found = await prisma.workflowRun.findUnique({ where: { id: approval.runId }, include: { workflow: { select: { id: true, title: true, createdById: true } }, steps: { where: { id: approval.stepId ?? "" } } } });
    run = found;
    workflowId = found?.workflow.id ?? null;
    actor = found ? await loadActor(approval.workspaceId, found.workflow.createdById ?? found.createdById) : null;
    const stepDef = found ? readRunInput(found.input).steps.find((s) => s.key === found.steps[0]?.stepKey) : undefined;
    if (stepDef) stepRef = { key: stepDef.key, name: stepDef.name };
    stepTimeout = stepDef?.timeoutSeconds ?? stepTimeout;
    continueOnError = Boolean(stepDef?.continueOnError);
  } else {
    actor = await loadActor(approval.workspaceId, approval.requestedById);
  }

  let result: Record<string, unknown> | undefined;
  let error: string | undefined;
  /** The call failed in a way that doesn't say whether the tool acted (at most once: never repeat it blindly). */
  let uncertain = false;
  if (!actor) {
    error = "The person this action runs as is no longer an active member of the workspace.";
  } else {
    // Record the attempt before calling the tool, with the key passed to providers that dedupe on it.
    const idempotencyKey = approvalIdempotencyKey(approval.id);
    await prisma.approval.update({ where: { id: approval.id }, data: { result: { attempt: { key: idempotencyKey, startedAt: new Date().toISOString() } } } });
    try {
      result = await runActionWithRetries(action, {
        workspaceId: approval.workspaceId,
        actor,
        runId: approval.runId,
        workflowId,
        idempotencyKey,
        input: payload,
        timeoutSeconds: stepTimeout,
        retries: 1,
      });
    } catch (err) {
      error = errorText(err);
      uncertain = needsHumanCheck(err, action, payload);
    }
  }
  const why = `The call failed in a way that doesn't tell us whether it worked (${(error ?? "").slice(0, 200)}).`;
  const shownError = error && uncertain ? needsAttentionMessage(action, why) : error;

  await prisma.approval.update({
    where: { id: approval.id },
    data: { status: error ? "failed" : "executed", result: boundJson(error ? { error: shownError, ...(uncertain ? { mayHaveRun: true } : {}) } : result) },
  });
  await logAudit({
    workspaceId: approval.workspaceId,
    userId: user.id,
    action: error ? "action.failed" : "action.execute",
    targetType: "approval",
    targetId: approval.id,
    details: `${action.label}${error ? ` failed: ${error.slice(0, 200)}` : " ran"}`,
    metadata: { actionType: action.type, runId: approval.runId, actorId: actor?.id ?? null },
  });

  if (approval.runId && approval.stepId && uncertain && run) {
    // The step waits for a person to check the tool and mark it done or retry it (engine.resolveStepAttention).
    await markNeedsAttention(run, run.workflow, approval.stepId, stepRef, action, why);
  } else if (approval.runId && approval.stepId) {
    await prisma.workflowRunStep.updateMany({
      where: { id: approval.stepId, status: "waiting_approval" },
      data: error
        ? { status: "failed", error, finishedAt: new Date() }
        : { status: "succeeded", output: boundJson(result), finishedAt: new Date() },
    });
    if (error && !continueOnError) {
      await finishRun(approval.runId, "failed", { error: `Approved action failed: ${error}` });
    } else {
      const jobId = await resumeRun(approval.runId, approval.workspaceId);
      if (jobId) await kickInline(jobId);
    }
  }
  await emitEvent("approval.decided", { approvalId: approval.id, status: error ? "failed" : "executed", actionType: approval.actionType }, { workspaceId: approval.workspaceId });
  const final = await prisma.approval.findUniqueOrThrow({ where: { id: approval.id } });
  return { approval: final, result, error: shownError };
}

/** Start a just-queued job right after the response (like the manual sync route). */
export async function kickInline(jobId: string): Promise<void> {
  if (process.env.JOBS_RUN_INLINE === "false" || process.env.VITEST) return;
  try {
    const { after } = await import("next/server");
    after(async () => {
      try {
        const { registerBuiltInJobHandlers, runJobById, defaultWorkerId } = await import("@/lib/jobs");
        registerBuiltInJobHandlers();
        await runJobById(jobId, defaultWorkerId("inline"));
      } catch (err) {
        console.error("[workflows] inline run failed:", errorText(err));
      }
    });
  } catch {
    // Outside a request: the cron/worker runner picks the job up.
  }
}

async function expireOne(approval: Approval): Promise<boolean> {
  const moved = await prisma.approval.updateMany({ where: { id: approval.id, status: "pending" }, data: { status: "expired", decidedAt: new Date(), reason: "Nobody decided before it expired." } });
  if (moved.count === 0) return false;
  if (approval.runId && approval.stepId) {
    await prisma.workflowRunStep.updateMany({ where: { id: approval.stepId, status: "waiting_approval" }, data: { status: "failed", error: "The approval expired.", finishedAt: new Date() } });
    await finishRun(approval.runId, "failed", { error: "An approval expired before anyone decided." });
  }
  await emitEvent("approval.decided", { approvalId: approval.id, status: "expired", actionType: approval.actionType }, { workspaceId: approval.workspaceId });
  return true;
}

/** The `approvals.expire` job: expire overdue approvals, then queue the next sweep if any remain. */
export async function expireApprovals(now = new Date()): Promise<{ expired: number }> {
  const due = await prisma.approval.findMany({ where: { status: "pending", expiresAt: { lte: now } }, take: 500 });
  let expired = 0;
  for (const a of due) if (await expireOne(a)) expired++;
  const next = await prisma.approval.findFirst({ where: { status: "pending", expiresAt: { gt: now } }, orderBy: { expiresAt: "asc" }, select: { expiresAt: true } });
  if (next?.expiresAt) await scheduleApprovalExpiry(next.expiresAt);
  return { expired };
}

/** Pending approvals this user may decide (nav badge). */
export async function countPendingFor(user: Decider): Promise<number> {
  return prisma.approval.count({
    where: { AND: [decidableWhere(user), { status: "pending" }, { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }] },
  });
}
