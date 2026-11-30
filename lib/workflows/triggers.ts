/**
 * What starts a workflow on its own (AI-03): schedules and events.
 *
 * Schedules: each enabled schedule workflow stores its next run in Workflow.nextRunAt (computed with
 * lib/workflows/cron.ts in the workflow's time zone). The self-rescheduling `workflows.schedule` job
 * starts every due workflow (claiming it with a compare-and-set on nextRunAt, so two runners never
 * start the same slot twice), moves nextRunAt on, and queues itself for the earliest next run
 * (at most an hour away). Saving a workflow queues it too, and lib/jobs/register/workflows.ts queues
 * one when a runner starts, so the chain restarts after a deploy.
 *
 * Events: one handler per workflow event type (lib/events.ts) starts every enabled workflow listening
 * for it whose filters match. Loop protection: a workflow never triggers itself, chains stop at
 * LIMITS.maxDepth hops, and a retried event dispatch doesn't start the same run twice (eventKey).
 */
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import type { EventMeta } from "@/lib/events";
import { nextCronRun } from "./cron";
import { readTrigger, type TriggerFilter } from "./definition";
import { compareValues, lookupPath } from "./template";
import { errorText, LIMITS, startRun, WorkflowLimitError } from "./engine";

export const WORKFLOW_SCHEDULE_JOB = "workflows.schedule";
const MAX_PER_TICK = 100;
const MAX_SLEEP_MS = 60 * 60_000;

/** Next run time for a workflow's trigger, or null when it isn't an enabled schedule. */
export function computeNextRunAt(trigger: unknown, enabled: boolean, after = new Date()): Date | null {
  const t = readTrigger(trigger);
  if (!enabled || t.type !== "schedule") return null;
  try {
    return nextCronRun(t.cron, t.timezone, after);
  } catch {
    return null;
  }
}

/** Queue the scheduler job at `at` (clamped to between 5 s and an hour from now). */
export async function ensureSchedulerQueued(at?: Date | null): Promise<void> {
  const now = Date.now();
  const target = at ? at.getTime() : now + MAX_SLEEP_MS;
  const runAt = new Date(Math.min(now + MAX_SLEEP_MS, Math.max(now + 5_000, target)));
  await enqueue(WORKFLOW_SCHEDULE_JOB, {}, { runAt, dedupeKey: `${WORKFLOW_SCHEDULE_JOB}:${runAt.toISOString().slice(0, 16)}`, maxAttempts: 3 }).catch((err) =>
    console.error("[workflows] could not queue the scheduler:", errorText(err))
  );
}

/** Start every due scheduled workflow. Returns how many runs started. */
export async function runDueSchedules(now = new Date()): Promise<{ started: number; skipped: number }> {
  const due = await prisma.workflow.findMany({
    where: { enabled: true, nextRunAt: { lte: now } },
    orderBy: { nextRunAt: "asc" },
    take: MAX_PER_TICK,
    select: { id: true, workspaceId: true, trigger: true, nextRunAt: true, createdById: true, title: true },
  });
  let started = 0;
  let skipped = 0;
  for (const wf of due) {
    const next = computeNextRunAt(wf.trigger, true, now);
    // Claim this slot: only the runner that moves nextRunAt on starts the run.
    const claimed = await prisma.workflow.updateMany({ where: { id: wf.id, nextRunAt: wf.nextRunAt }, data: { nextRunAt: next } });
    if (claimed.count === 0) continue;
    if (readTrigger(wf.trigger).type !== "schedule") continue;
    try {
      await startRun({
        workspaceId: wf.workspaceId,
        workflowId: wf.id,
        trigger: "schedule",
        input: { scheduledFor: wf.nextRunAt?.toISOString() ?? now.toISOString() },
        createdById: wf.createdById,
        requireEnabled: true,
      });
      started++;
    } catch (err) {
      skipped++;
      await prisma.workflowActivity
        .create({ data: { workspaceId: wf.workspaceId, workflowId: wf.id, workflowTitle: wf.title, status: "failed" } })
        .catch(() => undefined);
      if (!(err instanceof WorkflowLimitError)) console.error("[workflows] scheduled start failed:", errorText(err));
    }
  }
  return { started, skipped };
}

/** The `workflows.schedule` job body: run due schedules, then queue the next wake-up. */
export async function schedulerJob(now = new Date()) {
  try {
    return await runDueSchedules(now);
  } finally {
    const next = await prisma.workflow.findFirst({
      where: { enabled: true, nextRunAt: { not: null } },
      orderBy: { nextRunAt: "asc" },
      select: { nextRunAt: true },
    });
    if (next?.nextRunAt) await ensureSchedulerQueued(next.nextRunAt);
  }
}

// ── Events ──────────────────────────────────────────────────────────────────

export function filtersMatch(filters: TriggerFilter[], payload: Record<string, unknown>): boolean {
  return filters.every((f) => compareValues(lookupPath(payload, f.field), f.operator, f.value));
}

function eventKeyOf(meta: EventMeta, payload: Record<string, unknown>): string {
  return createHash("sha256").update(`${meta.type}|${meta.emittedAt}|${JSON.stringify(payload)}`).digest("hex").slice(0, 32);
}

/** The event handler: start matching workflows in the event's workspace. */
export async function handleWorkflowEvent(payload: Record<string, unknown>, meta: EventMeta): Promise<{ started: number }> {
  const origin = (payload._workflow ?? null) as { workflowId?: unknown; depth?: unknown } | null;
  const depth = typeof origin?.depth === "number" ? origin.depth : origin ? 1 : 0;
  if (depth >= LIMITS.maxDepth) return { started: 0 };

  const workflows = await prisma.workflow.findMany({
    where: { workspaceId: meta.workspaceId, enabled: true, trigger: { path: ["event"], equals: meta.type } },
    select: { id: true, trigger: true, createdById: true },
  });
  const eventKey = eventKeyOf(meta, payload);
  const { _workflow: _ignored, ...clean } = payload;
  void _ignored;
  let started = 0;
  for (const wf of workflows) {
    const trigger = readTrigger(wf.trigger);
    if (trigger.type !== "event" || trigger.event !== meta.type) continue;
    // Never react to your own runs (workflow.completed of itself, memories it created…).
    if (origin?.workflowId === wf.id || (meta.type === "workflow.completed" && clean.workflowId === wf.id)) continue;
    if (!filtersMatch(trigger.filters ?? [], clean)) continue;
    const already = await prisma.workflowRun.findFirst({ where: { workflowId: wf.id, input: { path: ["eventKey"], equals: eventKey } }, select: { id: true } });
    if (already) continue;
    try {
      await startRun({
        workspaceId: meta.workspaceId,
        workflowId: wf.id,
        trigger: "event",
        input: { event: meta.type, ...clean },
        createdById: wf.createdById,
        requireEnabled: true,
        depth,
        eventKey,
      });
      started++;
    } catch (err) {
      if (!(err instanceof WorkflowLimitError)) throw err;
      console.warn("[workflows] event run not started:", err.message);
    }
  }
  return { started };
}
