/**
 * The workflow engine (AI-03).
 *
 *   startRun({ workspaceId, workflowId, trigger: "manual", input, createdById })  → WorkflowRun (queued) + job
 *   executeRun(runId)   ← the `workflows.run` job: runs steps in order until done, failed or waiting
 *   decideApproval()    ← lib/workflows/approvals.ts: executes the approved action, then resumes the run
 *
 * A run snapshots the workflow's steps when it starts (run.input.definition), so editing a workflow
 * never changes a run in flight. Each step:
 *   1. is skipped when its `when` condition step came out the other way;
 *   2. has its config rendered with `{{ }}` (trigger payload + earlier step outputs) and validated
 *      against the action's zod schema;
 *   3. pauses the run behind an Approval when the step (or the action's default) requires one;
 *   4. otherwise records an attempt on the step (status running, output.attempt with its idempotency
 *      key) and runs with a timeout, retrying transient errors twice in process; if still transient,
 *      the step goes back to pending and the job retries later with backoff (completed steps are not
 *      repeated).
 * At most once (lib/actions/idempotency.ts): an external action that is not idempotent is retried only
 * when the error proves the tool did not act. If the call may have happened (timeout, dropped
 * connection, 5xx, or a worker that crashed mid-call and left the step `running`), the step becomes
 * `needs_attention` and the run pauses in `needs_attention` until a person checks the tool and marks
 * the step done or retries it (resolveStepAttention).
 * Every action runs AS the workflow owner (loadActor): their sources, document ACLs and tool accounts.
 * A run is canceled between steps if someone cancels it. Runs per workspace are capped.
 */
import type { Prisma, WorkflowRun } from "@prisma/client";
import { prisma } from "@/lib/db";
import { emitEvent } from "@/lib/events";
import { logAudit } from "@/lib/audit";
import { createNotification } from "@/lib/notifications";
import { enqueue, PermanentJobError } from "@/lib/jobs/queue";
import { isTransientError } from "@/lib/retry";
import { getAction, validateActionInput } from "@/lib/actions/registry";
import { loadActor } from "@/lib/actions/actor";
import { PermanentActionError, type ActionActor, type AnyActionDefinition } from "@/lib/actions/types";
import { isIdempotentFor, mayHaveExecuted, needsAttentionMessage, provablyNotExecuted, stepIdempotencyKey, toolNameFor } from "@/lib/actions/idempotency";
import { renderValue, type TemplateContext } from "./template";
import { readDefinition, type WorkflowStep } from "./definition";
import { createStepApproval } from "./approvals";
import { actionModeFor } from "@/lib/connector-policy-server";
import { isDemoWorkspace, simulateDemoAction } from "@/lib/demo/actions";

export const WORKFLOW_RUN_JOB = "workflows.run";
export const RUN_TRIGGERS = ["manual", "schedule", "event", "chat", "workflow"] as const;
export type RunTrigger = (typeof RUN_TRIGGERS)[number];

/** needs_attention: paused because an external call may or may not have happened (see header). */
export const ACTIVE_RUN_STATUSES = ["queued", "running", "waiting_approval", "needs_attention"];
export const FINISHED_RUN_STATUSES = ["succeeded", "failed", "canceled"];

export const LIMITS = {
  activeRunsPerWorkspace: Number(process.env.WORKFLOW_MAX_ACTIVE_RUNS) || 25,
  runsPerDayPerWorkspace: Number(process.env.WORKFLOW_MAX_RUNS_PER_DAY) || 500,
  defaultStepTimeoutSeconds: 60,
  inProcessRetries: 2,
  /** Chained runs (a workflow started by another workflow's event) stop at this depth. */
  maxDepth: 3,
};

const MAX_OUTPUT_CHARS = 50_000;

export class WorkflowLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowLimitError";
  }
}

export class WorkflowNotFoundError extends Error {
  constructor() {
    super("Workflow not found");
    this.name = "WorkflowNotFoundError";
  }
}

class StepTimeoutError extends Error {
  constructor(seconds: number) {
    super(`The step took longer than ${seconds} seconds and was stopped.`);
    this.name = "StepTimeoutError";
  }
}

/** Keep stored outputs bounded (JSON columns and the UI). */
export function boundJson(value: unknown): Prisma.InputJsonValue {
  let text: string;
  try {
    text = JSON.stringify(value ?? {});
  } catch {
    return { error: "Output could not be stored" };
  }
  if (text.length <= MAX_OUTPUT_CHARS) return JSON.parse(text) as Prisma.InputJsonValue;
  return { truncated: true, preview: text.slice(0, MAX_OUTPUT_CHARS) };
}

export interface RunInput {
  /** The trigger payload ({{ trigger.* }}). */
  trigger: Record<string, unknown>;
  /** Steps as they were when the run started. */
  steps: WorkflowStep[];
  /** How many workflow hops led here (loop protection). */
  depth: number;
  /** Set for event-started runs, so a retried event dispatch doesn't start the same run twice. */
  eventKey?: string;
}

export function readRunInput(value: unknown): RunInput {
  const v = (value ?? {}) as Partial<RunInput>;
  return {
    trigger: v.trigger && typeof v.trigger === "object" ? (v.trigger as Record<string, unknown>) : {},
    steps: readDefinition({ steps: v.steps ?? [] }).steps,
    depth: typeof v.depth === "number" ? v.depth : 0,
    eventKey: typeof v.eventKey === "string" ? v.eventKey : undefined,
  };
}

/** Throws WorkflowLimitError when the workspace is at its run caps. */
export async function assertRunCapacity(workspaceId: string): Promise<void> {
  const [active, today] = await Promise.all([
    prisma.workflowRun.count({ where: { workspaceId, status: { in: ACTIVE_RUN_STATUSES } } }),
    prisma.workflowRun.count({ where: { workspaceId, createdAt: { gte: new Date(Date.now() - 86_400_000) } } }),
  ]);
  if (active >= LIMITS.activeRunsPerWorkspace) {
    throw new WorkflowLimitError(`This workspace already has ${active} workflow runs in progress. Wait for some to finish or cancel them.`);
  }
  if (today >= LIMITS.runsPerDayPerWorkspace) {
    throw new WorkflowLimitError(`This workspace has reached its limit of ${LIMITS.runsPerDayPerWorkspace} workflow runs in 24 hours.`);
  }
}

export interface StartRunInput {
  workspaceId: string;
  workflowId: string;
  trigger: RunTrigger;
  input?: Record<string, unknown>;
  createdById?: string | null;
  /** Scheduled and event runs need the workflow enabled; manual/test runs don't. */
  requireEnabled?: boolean;
  depth?: number;
  eventKey?: string;
}

/** Create a queued run with one pending row per step, and queue the job that executes it. */
export async function startRun(input: StartRunInput): Promise<WorkflowRun & { jobId: string }> {
  const workflow = await prisma.workflow.findFirst({ where: { id: input.workflowId, workspaceId: input.workspaceId } });
  if (!workflow) throw new WorkflowNotFoundError();
  if (input.requireEnabled && !workflow.enabled) throw new WorkflowLimitError("This workflow is turned off.");
  const definition = readDefinition(workflow.definition);
  if (definition.steps.length === 0) throw new WorkflowLimitError("This workflow has no steps yet.");
  await assertRunCapacity(input.workspaceId);

  const runInput: RunInput = {
    trigger: input.input ?? {},
    steps: definition.steps,
    depth: input.depth ?? 0,
    ...(input.eventKey ? { eventKey: input.eventKey } : {}),
  };
  const run = await prisma.$transaction(async (tx) => {
    const created = await tx.workflowRun.create({
      data: {
        workspaceId: input.workspaceId,
        workflowId: workflow.id,
        status: "queued",
        trigger: input.trigger,
        input: boundJson(runInput),
        createdById: input.createdById ?? null,
      },
    });
    await tx.workflowRunStep.createMany({
      data: definition.steps.map((s) => ({ runId: created.id, stepKey: s.key, type: s.type, status: "pending" })),
    });
    return created;
  });
  const job = await enqueue(WORKFLOW_RUN_JOB, { runId: run.id }, { workspaceId: input.workspaceId, dedupeKey: `${WORKFLOW_RUN_JOB}:${run.id}`, maxAttempts: 4 });
  return { ...run, jobId: job.id };
}

/** Put a paused run back in the queue (after an approval). */
export async function resumeRun(runId: string, workspaceId: string): Promise<string | null> {
  const moved = await prisma.workflowRun.updateMany({ where: { id: runId, workspaceId, status: "waiting_approval" }, data: { status: "queued" } });
  if (moved.count === 0) return null;
  const job = await enqueue(WORKFLOW_RUN_JOB, { runId }, { workspaceId, dedupeKey: `${WORKFLOW_RUN_JOB}:${runId}`, maxAttempts: 4 });
  return job.id;
}

async function runAction(
  action: AnyActionDefinition,
  args: {
    workspaceId: string;
    actor: ActionActor;
    runId: string | null;
    workflowId: string | null;
    input: Record<string, unknown>;
    timeoutSeconds: number;
    /** Passed to the action as ctx.idempotencyKey (stable across retries of the same step). */
    idempotencyKey?: string;
  }
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new StepTimeoutError(args.timeoutSeconds));
    }, args.timeoutSeconds * 1000);
  });
  try {
    // A demo workspace (lib/demo) records outside actions instead of sending them.
    if (action.external && (await isDemoWorkspace(args.workspaceId))) {
      return await simulateDemoAction(action, { workspaceId: args.workspaceId, actorId: args.actor.id, runId: args.runId }, args.input);
    }
    return await Promise.race([
      action.run(
        { workspaceId: args.workspaceId, actor: args.actor, runId: args.runId, workflowId: args.workflowId, signal: controller.signal, ...(args.idempotencyKey ? { idempotencyKey: args.idempotencyKey } : {}) },
        args.input
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Is this error worth retrying? An external action that is not idempotent (for this input) is retried
 * only when the tool certainly did not act (429, 503, never connected). Others: transient errors and
 * timeouts.
 */
export function isRetryable(err: unknown, action: AnyActionDefinition, input?: unknown): boolean {
  if (err instanceof PermanentActionError) return false;
  if (action.external && !isIdempotentFor(action, input)) return provablyNotExecuted(err);
  if (err instanceof StepTimeoutError) return true;
  return isTransientError(err);
}

/** Did a failed call of this action possibly take effect in a way we must not repeat blindly? */
export function needsHumanCheck(err: unknown, action: AnyActionDefinition, input?: unknown): boolean {
  return action.external && !isIdempotentFor(action, input) && mayHaveExecuted(err);
}

/** Run an action with in-process retries for transient errors. Throws the last error. */
export async function runActionWithRetries(
  action: AnyActionDefinition,
  args: Parameters<typeof runAction>[1] & { retries?: number; sleep?: (ms: number) => Promise<void> }
): Promise<Record<string, unknown>> {
  const retries = args.retries ?? LIMITS.inProcessRetries;
  const sleep = args.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await runAction(action, args);
    } catch (err) {
      if (attempt >= retries || !isRetryable(err, action, args.input)) throw err;
      await sleep(Math.min(8000, 1000 * 2 ** attempt));
    }
  }
}

export function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "Unknown error";
  return raw.replace(/\s+/g, " ").trim().slice(0, 1000) || "Unknown error";
}

function contextFor(run: { id: string; createdAt: Date; startedAt: Date | null }, workflow: { id: string; title: string }, input: RunInput): TemplateContext {
  return {
    trigger: input.trigger,
    steps: {},
    workflow: { id: workflow.id, title: workflow.title },
    run: { id: run.id, startedAt: (run.startedAt ?? run.createdAt).toISOString() },
    now: new Date().toISOString(),
  };
}

export interface ExecuteOptions {
  /** Attempt number of the job (1-based) and its max; a transient failure retries via the queue until the last one. */
  attempt?: number;
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Execute (or continue) a run. Safe to call again: finished steps are never repeated. */
export async function executeRun(runId: string, options: ExecuteOptions = {}): Promise<{ status: string }> {
  const run = await prisma.workflowRun.findUnique({ where: { id: runId }, include: { steps: true, workflow: true } });
  if (!run) return { status: "missing" };
  if (!["queued", "running"].includes(run.status)) return { status: run.status };
  const { workflow } = run;
  const input = readRunInput(run.input);

  const ownerId = workflow.createdById ?? run.createdById;
  const actor = await loadActor(run.workspaceId, ownerId);
  if (!actor) {
    await finishRun(run.id, "failed", { error: "The workflow's owner is no longer an active member of this workspace. Give the workflow a new owner by editing and saving it." });
    return { status: "failed" };
  }

  const claimed = await prisma.workflowRun.updateMany({
    where: { id: run.id, status: { in: ["queued", "running"] } },
    data: { status: "running", startedAt: run.startedAt ?? new Date() },
  });
  if (claimed.count === 0) return { status: "canceled" };

  const ctx = contextFor(run, workflow, input);
  const outputs = ctx.steps as Record<string, unknown>;
  const rows = new Map(run.steps.map((s) => [s.stepKey, s]));

  for (let index = 0; index < input.steps.length; index++) {
    const step = input.steps[index];
    const row = rows.get(step.key);
    if (!row) continue;
    if (row.status === "succeeded" || row.status === "skipped") {
      outputs[step.key] = row.output;
      continue;
    }
    if (row.status === "failed") {
      if (step.continueOnError) {
        outputs[step.key] = { error: row.error };
        continue;
      }
      await finishRun(run.id, "failed", { error: row.error ?? `Step "${step.key}" failed.` });
      return { status: "failed" };
    }

    if (row.status === "needs_attention") {
      // Waiting for a person (resolveStepAttention moves it on).
      await pauseForAttention(run.id);
      return { status: "needs_attention" };
    }

    // Stop between steps if the run was canceled meanwhile.
    const current = await prisma.workflowRun.findUnique({ where: { id: run.id }, select: { status: true } });
    if (current?.status !== "running") return { status: current?.status ?? "missing" };

    if (row.status === "running") {
      // A previous attempt stopped mid-step (worker crash or lost lock): its call may have reached the tool.
      const previous = getAction(step.type);
      if (previous && previous.external && !isIdempotentFor(previous, row.input)) {
        await markNeedsAttention(run, workflow, row.id, step, previous, "The worker running this step stopped before Noviant heard back.");
        return { status: "needs_attention" };
      }
    }

    if (step.when) {
      const cond = outputs[step.when.step] as { result?: unknown } | undefined;
      if (cond?.result !== step.when.equals) {
        const out = { skipped: true, reason: `Condition "${step.when.step}" was ${cond?.result === undefined ? "not evaluated" : String(cond.result)}` };
        await prisma.workflowRunStep.update({ where: { id: row.id }, data: { status: "skipped", output: out, finishedAt: new Date() } });
        outputs[step.key] = out;
        continue;
      }
    }

    const action = getAction(step.type);
    if (!action) {
      await failStep(row.id, `Unknown step type "${step.type}".`);
      if (step.continueOnError) continue;
      await finishRun(run.id, "failed", { error: `Step "${step.key}" uses an unknown action "${step.type}".` });
      return { status: "failed" };
    }

    ctx.now = new Date().toISOString();
    const rendered = renderValue(step.config ?? {}, ctx);
    const valid = validateActionInput(step.type, rendered);
    if (!valid.ok) {
      await prisma.workflowRunStep.update({ where: { id: row.id }, data: { status: "failed", input: boundJson(rendered), error: `Invalid input: ${valid.error}`, finishedAt: new Date() } });
      if (step.continueOnError) {
        outputs[step.key] = { error: valid.error };
        continue;
      }
      await finishRun(run.id, "failed", { error: `Step "${step.name || step.key}" has invalid input: ${valid.error}` });
      return { status: "failed" };
    }

    // The workspace connector policy can make a tool read only, or make every action in it wait
    // for approval, whatever the workflow says (lib/connector-policy.ts).
    const mode = await actionModeFor(run.workspaceId, action.provider);
    if (mode === "read_only") {
      const error = `An admin made this tool read only for Noviant, so "${action.label}" can't run.`;
      await failStep(row.id, error);
      if (step.continueOnError) {
        outputs[step.key] = { error };
        continue;
      }
      await finishRun(run.id, "failed", { error });
      return { status: "failed" };
    }
    const needsApproval = mode === "approval" || (step.requiresApproval ?? action.requiresApproval);
    if (needsApproval) {
      await prisma.workflowRunStep.update({ where: { id: row.id }, data: { status: "waiting_approval", input: boundJson(valid.value), startedAt: new Date(), error: null } });
      await createStepApproval({ workspaceId: run.workspaceId, runId: run.id, stepId: row.id, workflow, owner: actor, action, input: valid.value });
      await prisma.workflowRun.updateMany({ where: { id: run.id, status: "running" }, data: { status: "waiting_approval" } });
      return { status: "waiting_approval" };
    }

    // Record the attempt BEFORE calling the tool: a retry that finds the step still running knows the
    // call may have started (see the recovery check above).
    const idempotencyKey = stepIdempotencyKey(row.id);
    const attemptNumber = previousAttempt(row.output) + 1;
    await prisma.workflowRunStep.update({
      where: { id: row.id },
      data: {
        status: "running",
        input: boundJson(valid.value),
        startedAt: new Date(),
        error: null,
        output: { attempt: { key: idempotencyKey, number: attemptNumber, startedAt: new Date().toISOString() } },
      },
    });
    let output: Record<string, unknown>;
    try {
      output = await runActionWithRetries(action, {
        workspaceId: run.workspaceId,
        actor,
        runId: run.id,
        workflowId: workflow.id,
        idempotencyKey,
        input: valid.value,
        timeoutSeconds: step.timeoutSeconds ?? LIMITS.defaultStepTimeoutSeconds,
        retries: step.retries ?? LIMITS.inProcessRetries,
        sleep: options.sleep,
      });
    } catch (err) {
      const message = errorText(err);
      const attempt = options.attempt ?? 1;
      const maxAttempts = options.maxAttempts ?? 1;
      if (isRetryable(err, action, valid.value) && attempt < maxAttempts) {
        // Let the queue retry the run later with backoff; this step starts over then.
        await prisma.workflowRunStep.update({ where: { id: row.id }, data: { status: "pending", error: `Will retry: ${message}` } });
        throw err;
      }
      if (needsHumanCheck(err, action, valid.value)) {
        await markNeedsAttention(run, workflow, row.id, step, action, `The call failed in a way that doesn't tell us whether it worked (${message.slice(0, 200)}).`);
        return { status: "needs_attention" };
      }
      await failStep(row.id, message);
      if (step.continueOnError) {
        outputs[step.key] = { error: message };
        continue;
      }
      await finishRun(run.id, "failed", { error: `Step "${step.name || step.key}" failed: ${message}` });
      return { status: "failed" };
    }

    await prisma.workflowRunStep.update({ where: { id: row.id }, data: { status: "succeeded", output: boundJson(output), finishedAt: new Date() } });
    outputs[step.key] = output;

    if (step.type === "condition" && output.result === false && output.stop === true) {
      const rest = input.steps.slice(index + 1).map((s) => rows.get(s.key)?.id).filter((id): id is string => Boolean(id));
      if (rest.length) {
        await prisma.workflowRunStep.updateMany({ where: { id: { in: rest }, status: "pending" }, data: { status: "skipped", output: { skipped: true, reason: `Stopped by condition "${step.key}"` }, finishedAt: new Date() } });
      }
      break;
    }
  }

  await finishRun(run.id, "succeeded", { output: outputs });
  return { status: "succeeded" };
}

function previousAttempt(output: unknown): number {
  const n = (output as { attempt?: { number?: unknown } } | null)?.attempt?.number;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

async function pauseForAttention(runId: string) {
  await prisma.workflowRun.updateMany({ where: { id: runId, status: { in: ["queued", "running", "waiting_approval"] } }, data: { status: "needs_attention" } });
}

/** Stop before repeating an external call that may already have happened, and ask a person to check. */
export async function markNeedsAttention(
  run: { id: string; workspaceId: string; createdById: string | null },
  workflow: { id: string; title: string; createdById: string | null },
  stepId: string,
  step: Pick<WorkflowStep, "key" | "name">,
  action: AnyActionDefinition,
  why: string
) {
  const message = needsAttentionMessage(action, why);
  await prisma.workflowRunStep.update({ where: { id: stepId }, data: { status: "needs_attention", error: message } });
  await pauseForAttention(run.id);
  await logAudit({
    workspaceId: run.workspaceId,
    userId: null,
    action: "workflow.step_needs_attention",
    targetType: "workflow_run",
    targetId: run.id,
    details: `${workflow.title}: step "${step.name || step.key}" (${action.type}) may have run; waiting for a person to check ${toolNameFor(action)}`,
    metadata: { workflowId: workflow.id, stepId, actionType: action.type },
  }).catch(() => undefined);
  const ownerId = workflow.createdById ?? run.createdById;
  if (ownerId) {
    await createNotification({
      workspaceId: run.workspaceId,
      userId: ownerId,
      title: `Check a workflow step: ${workflow.title}`,
      message: message.slice(0, 300),
      iconType: "AlertTriangle",
      link: `/dashboard/workflows?workflow=${workflow.id}&run=${run.id}`,
    });
  }
}

export class StepAttentionError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "StepAttentionError";
    this.status = status;
  }
}

/**
 * A person checked the tool for a `needs_attention` step: "done" records it as succeeded (it did
 * happen) and continues the run with the next step; "retry" runs the step again (it did not happen).
 * Returns the queued job id. Throws StepAttentionError (404/409) for the route.
 */
export async function resolveStepAttention(args: {
  workspaceId: string;
  runId: string;
  stepId: string;
  resolution: "done" | "retry";
  user: { id: string; name: string | null; email: string };
}): Promise<{ jobId: string }> {
  const run = await prisma.workflowRun.findFirst({ where: { id: args.runId, workspaceId: args.workspaceId }, include: { steps: { where: { id: args.stepId } } } });
  const step = run?.steps[0];
  if (!run || !step) throw new StepAttentionError("Step not found", 404);
  if (run.status !== "needs_attention" || step.status !== "needs_attention") throw new StepAttentionError("This step isn't waiting for a check.", 409);
  const who = args.user.name || args.user.email;
  const now = new Date();
  const data: Prisma.WorkflowRunStepUpdateManyMutationInput =
    args.resolution === "done"
      ? { status: "succeeded", error: null, finishedAt: now, output: boundJson({ markedDone: true, markedDoneBy: who, attempt: (step.output as { attempt?: unknown } | null)?.attempt ?? null }) }
      : { status: "pending", error: null, startedAt: null, output: boundJson({ retriedBy: who, attempt: (step.output as { attempt?: unknown } | null)?.attempt ?? null }) };
  const moved = await prisma.workflowRunStep.updateMany({ where: { id: step.id, status: "needs_attention" }, data });
  if (moved.count === 0) throw new StepAttentionError("Someone else already resolved this step.", 409);
  await prisma.workflowRun.updateMany({ where: { id: run.id, status: "needs_attention" }, data: { status: "queued" } });
  await logAudit({
    workspaceId: args.workspaceId,
    userId: args.user.id,
    action: args.resolution === "done" ? "workflow.step_marked_done" : "workflow.step_retried",
    targetType: "workflow_run",
    targetId: run.id,
    details: `${args.resolution === "done" ? "Marked as done" : "Retried"} step ${step.stepKey} (${step.type}) after checking the tool`,
    metadata: { workflowId: run.workflowId, stepId: step.id, actionType: step.type },
  });
  const job = await enqueue(WORKFLOW_RUN_JOB, { runId: run.id }, { workspaceId: args.workspaceId, dedupeKey: `${WORKFLOW_RUN_JOB}:${run.id}`, maxAttempts: 4 });
  return { jobId: job.id };
}

async function failStep(stepId: string, error: string) {
  await prisma.workflowRunStep.update({ where: { id: stepId }, data: { status: "failed", error, finishedAt: new Date() } });
}

/**
 * Close a run (only if it is still active, so a cancel always wins), update the workflow's summary
 * columns and activity log, emit workflow.completed and tell the owner about failures.
 */
export async function finishRun(runId: string, status: "succeeded" | "failed" | "canceled", result: { output?: unknown; error?: string } = {}): Promise<boolean> {
  const done = await prisma.workflowRun.updateMany({
    where: { id: runId, status: { in: ACTIVE_RUN_STATUSES } },
    data: {
      status,
      finishedAt: new Date(),
      ...(result.output !== undefined ? { output: boundJson(result.output) } : {}),
      ...(result.error ? { error: result.error.slice(0, 2000) } : {}),
    },
  });
  if (done.count === 0) return false;
  const run = await prisma.workflowRun.findUnique({ where: { id: runId }, include: { workflow: { select: { id: true, title: true, createdById: true } } } });
  if (!run) return true;
  // Steps that never started are skipped.
  await prisma.workflowRunStep.updateMany({
    where: { runId, status: { in: ["pending", "running", "waiting_approval"] } },
    data: { status: "skipped", finishedAt: new Date() },
  });

  const now = new Date();
  await prisma.workflow.update({
    where: { id: run.workflowId },
    data: {
      executions: { increment: 1 },
      lastRun: now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }),
      lastRunTime: now.toISOString(),
    },
  });
  await prisma.workflowActivity.create({
    data: { workspaceId: run.workspaceId, workflowId: run.workflowId, workflowTitle: run.workflow.title, status: status === "succeeded" ? "success" : status },
  });
  await logAudit({
    workspaceId: run.workspaceId,
    userId: null,
    action: `workflow.run_${status}`,
    targetType: "workflow_run",
    targetId: run.id,
    details: `${run.workflow.title}: run ${status}${result.error ? ` (${result.error.slice(0, 200)})` : ""}`,
    metadata: { workflowId: run.workflowId, trigger: run.trigger },
  }).catch(() => undefined);

  const input = readRunInput(run.input);
  await emitEvent(
    "workflow.completed",
    { workflowId: run.workflowId, runId: run.id, status, _workflow: { workflowId: run.workflowId, runId: run.id, depth: input.depth + 1 } },
    { workspaceId: run.workspaceId }
  );
  if (status === "failed") {
    const ownerId = run.workflow.createdById ?? run.createdById;
    if (ownerId) {
      await createNotification({
        workspaceId: run.workspaceId,
        userId: ownerId,
        title: `Workflow failed: ${run.workflow.title}`,
        message: (result.error ?? "A step failed.").slice(0, 300),
        iconType: "AlertTriangle",
        link: `/dashboard/workflows?workflow=${run.workflowId}&run=${run.id}`,
      });
    }
  }
  return true;
}

/** Cancel an active run: pending approvals expire, unfinished steps are skipped. */
export async function cancelRun(runId: string, workspaceId: string, reason: string): Promise<boolean> {
  const run = await prisma.workflowRun.findFirst({ where: { id: runId, workspaceId }, select: { id: true } });
  if (!run) return false;
  const ok = await finishRun(runId, "canceled", { error: reason });
  if (ok) {
    await prisma.approval.updateMany({ where: { runId, status: "pending" }, data: { status: "expired", reason: "The run was canceled.", decidedAt: new Date() } });
  }
  return ok;
}

/** The `workflows.run` job. */
export async function handleWorkflowRunJob(payload: { runId?: unknown }, job: { attempts: number; maxAttempts: number }) {
  if (typeof payload.runId !== "string") throw new PermanentJobError("workflows.run needs a runId");
  return executeRun(payload.runId, { attempt: job.attempts, maxAttempts: job.maxAttempts });
}
