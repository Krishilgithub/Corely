import { prisma } from "@/lib/db";
import { finishSyncRun } from "@/modules/sources/pipeline";
import { enqueue, LOCK_TIMEOUT_MS } from "./queue";
import { SYNCABLE_SOURCE_TYPES } from "./connectors";
import { enqueueSourceSync, INTERRUPTED_RUN_MESSAGE, SOURCE_SYNC_JOB } from "./source-sync";
import { BILLING_RECONCILE_JOB } from "./register/billing";

export const SCHEDULER_TICK_JOB = "scheduler.tick";
export const JOBS_CLEANUP_JOB = "jobs.cleanup";

/** A run or a "syncing" source with no live job for this long has died. */
export const SYNC_STALE_MS = (Number(process.env.SYNC_STALE_MINUTES) || 30) * 60_000;
/** Sources queued per tick; the rest wait for the next tick. */
const MAX_SOURCES_PER_TICK = 200;
/** Daily cleanup time (UTC hour). */
const CLEANUP_HOUR_UTC = 3;
/** Daily Stripe reconciliation time (UTC hour). */
const BILLING_RECONCILE_HOUR_UTC = 5;

/** Limit a pass to one workspace (admin "sync everything now", tests). Default: all workspaces. */
export interface SchedulerScope {
  workspaceId?: string;
}

export interface SchedulerTickResult {
  staleRunsFailed: number;
  stuckSourcesReset: number;
  syncsQueued: number;
}

/** Ids of the given sources that have a source.sync job running with a fresh lock (or also queued). */
async function sourcesWithLiveJobs(sourceIds: string[], includeQueued: boolean): Promise<Set<string>> {
  if (sourceIds.length === 0) return new Set();
  const running = { status: "running", lockedAt: { gt: new Date(Date.now() - LOCK_TIMEOUT_MS) } };
  const jobs = await prisma.job.findMany({
    where: { type: SOURCE_SYNC_JOB, OR: includeQueued ? [running, { status: "queued" }] : [running] },
    select: { payload: true },
  });
  const wanted = new Set(sourceIds);
  const live = new Set<string>();
  for (const job of jobs) {
    const id = (job.payload as { sourceId?: unknown } | null)?.sourceId;
    if (typeof id === "string" && wanted.has(id)) live.add(id);
  }
  return live;
}

/** Fail runs that have been "running" too long with no running job behind them (CON-12). */
export async function failStaleRuns(now = new Date(), scope: SchedulerScope = {}): Promise<number> {
  const stale = await prisma.syncRun.findMany({
    where: {
      status: "running",
      startedAt: { lt: new Date(now.getTime() - SYNC_STALE_MS) },
      ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}),
    },
    select: { id: true, sourceId: true },
    take: 500,
  });
  const live = await sourcesWithLiveJobs(stale.map(r => r.sourceId), false);
  let failed = 0;
  for (const run of stale) {
    if (live.has(run.sourceId)) continue;
    await finishSyncRun(run.id, { status: "failed", error: INTERRUPTED_RUN_MESSAGE });
    failed++;
  }
  return failed;
}

/**
 * Sources left in "syncing" by something outside the queue (e.g. an OAuth callback that synced inline
 * and crashed) with no running run and no live job: show an error instead of a spinner forever.
 */
export async function resetStuckSources(now = new Date(), scope: SchedulerScope = {}): Promise<number> {
  const stuck = await prisma.source.findMany({
    where: {
      status: "syncing",
      ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}),
      updatedAt: { lt: new Date(now.getTime() - SYNC_STALE_MS) },
      syncRuns: { none: { status: "running" } },
    },
    select: { id: true },
    take: 500,
  });
  const live = await sourcesWithLiveJobs(stuck.map(s => s.id), true);
  const ids = stuck.map(s => s.id).filter(id => !live.has(id));
  if (ids.length === 0) return 0;
  const { count } = await prisma.source.updateMany({
    where: { id: { in: ids }, status: "syncing" },
    data: { status: "error", errorMessage: "The last sync stopped without finishing. Sync again, or reconnect the source if this keeps happening." },
  });
  return count;
}

/** The next time it is `hourUtc`:00 UTC, strictly after `now`. */
function nextDailyAt(now: Date, hourUtc: number): Date {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

function nextCleanupAt(now: Date): Date {
  return nextDailyAt(now, CLEANUP_HOUR_UTC);
}

/**
 * Dedupe key of the billing.reconcile run for the day it runs on. Queue dedupe keys only hold while a
 * job is queued/running, so the key names the day: every tick of the day returns the same queued
 * job, and once it has run the next tick queues tomorrow's. At most one reconcile per UTC day.
 */
export function billingReconcileDedupeKey(runAt: Date): string {
  return `${BILLING_RECONCILE_JOB}:${runAt.toISOString().slice(0, 10)}`;
}

/** Keep one billing.reconcile queued for the next BILLING_RECONCILE_HOUR_UTC (the handler no-ops without Stripe). */
export async function scheduleBillingReconcile(now = new Date()) {
  const runAt = nextDailyAt(now, BILLING_RECONCILE_HOUR_UTC);
  return enqueue(BILLING_RECONCILE_JOB, {}, { dedupeKey: billingReconcileDedupeKey(runAt), runAt, maxAttempts: 3 });
}

/**
 * Safety net for scheduled workflows: `workflows.schedule` re-queues itself after every pass, so a
 * single lost job (a crash between finishing and re-queueing, a manual purge) would stop every
 * schedule. When enabled scheduled workflows exist and no scheduler job is queued or running, queue
 * one for the earliest nextRunAt (ensureSchedulerQueued clamps it to 5 s – 1 h from now).
 * Returns true when it had to queue one.
 */
export async function ensureWorkflowScheduler(): Promise<boolean> {
  const { ensureSchedulerQueued, WORKFLOW_SCHEDULE_JOB } = await import("@/lib/workflows/triggers");
  const live = await prisma.job.count({ where: { type: WORKFLOW_SCHEDULE_JOB, status: { in: ["queued", "running"] } } });
  if (live > 0) return false;
  const next = await prisma.workflow.findFirst({
    where: { enabled: true, nextRunAt: { not: null } },
    orderBy: { nextRunAt: "asc" },
    select: { nextRunAt: true },
  });
  if (!next?.nextRunAt) return false;
  await ensureSchedulerQueued(next.nextRunAt);
  return true;
}

/**
 * One scheduler pass, safe to run often and from several runners at once (everything is deduped):
 * close dead runs, un-stick sources, queue `source.sync` for every enabled source whose nextSyncAt is
 * due, keep one daily `jobs.cleanup` and one daily `billing.reconcile` queued, and make sure the
 * workflow scheduler job exists (ensureWorkflowScheduler).
 */
export async function schedulerTick(now = new Date(), scope: SchedulerScope = {}): Promise<SchedulerTickResult> {
  const staleRunsFailed = await failStaleRuns(now, scope);
  const stuckSourcesReset = await resetStuckSources(now, scope);

  const due = await prisma.source.findMany({
    where: {
      ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}),
      scheduleEnabled: true,
      type: { in: SYNCABLE_SOURCE_TYPES },
      status: { not: "syncing" },
      OR: [{ nextSyncAt: null }, { nextSyncAt: { lte: now } }],
    },
    orderBy: { nextSyncAt: { sort: "asc", nulls: "first" } },
    take: MAX_SOURCES_PER_TICK,
    select: { id: true, workspaceId: true, syncIntervalMinutes: true },
  });

  let syncsQueued = 0;
  for (const source of due) {
    const job = await enqueueSourceSync(source, "schedule");
    if (!job.deduped) syncsQueued++;
    // Move the schedule on now, so the next tick does not pick it again while the job waits.
    // finishSyncRun sets it again from the real finish time.
    const interval = Math.max(5, source.syncIntervalMinutes || 60);
    await prisma.source.update({
      where: { id: source.id },
      data: { nextSyncAt: new Date(now.getTime() + interval * 60_000) },
    });
  }

  if (!scope.workspaceId) {
    await enqueue(JOBS_CLEANUP_JOB, {}, { dedupeKey: JOBS_CLEANUP_JOB, runAt: nextCleanupAt(now), maxAttempts: 3 });
    await scheduleBillingReconcile(now);
    await ensureWorkflowScheduler().catch(err =>
      console.error("[Jobs] Could not check the workflow scheduler:", err instanceof Error ? err.message : err)
    );
  }

  return { staleRunsFailed, stuckSourcesReset, syncsQueued };
}

/** Retention for finished jobs and sync history. */
export const RETENTION = {
  succeededJobsDays: 7,
  failedJobsDays: 30,
  syncRunsDays: 90,
};

export async function cleanupJobs(now = new Date()): Promise<{ jobs: number; syncRuns: number }> {
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
  const [succeeded, failed, runs] = await Promise.all([
    prisma.job.deleteMany({ where: { status: "succeeded", finishedAt: { lt: daysAgo(RETENTION.succeededJobsDays) } } }),
    prisma.job.deleteMany({ where: { status: { in: ["failed", "dead"] }, finishedAt: { lt: daysAgo(RETENTION.failedJobsDays) } } }),
    prisma.syncRun.deleteMany({ where: { status: { not: "running" }, startedAt: { lt: daysAgo(RETENTION.syncRunsDays) } } }),
  ]);
  return { jobs: succeeded.count + failed.count, syncRuns: runs.count };
}
