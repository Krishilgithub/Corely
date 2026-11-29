/**
 * Postgres-backed job queue (CON-04). No Redis: jobs live in the `jobs` table (prisma `Job`).
 *
 *   await enqueue("source.sync", { sourceId, trigger: "manual" }, { dedupeKey: `source.sync:${sourceId}`, workspaceId });
 *   registerJobHandler("source.sync", async (payload, ctx) => { ... });
 *   await runDueJobs({ budgetMs: 50_000, workerId: "cron:abc" });
 *
 * Life of a job: queued → running (claimed with FOR UPDATE SKIP LOCKED, attempts+1, locked_at/by set,
 * lock refreshed every 30 s while the handler runs) → succeeded | queued again with exponential
 * backoff + jitter | dead (attempts exhausted) | failed (PermanentJobError: retrying cannot help).
 * A running job whose lock is older than the lock timeout (worker died, function timed out) is put
 * back in the queue, or marked dead if it has no attempts left.
 *
 * dedupeKey is unique while the job is active (queued/running) and cleared when it finishes, so the
 * same key can be enqueued again later. Enqueueing a key that is active returns the existing job.
 */

import os from "node:os";
import { randomUUID } from "node:crypto";
import { Prisma, type Job } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getJobHandler, registeredJobTypes } from "./registry";

export type { Job };

/** Handler finished badly and retrying cannot help (bad payload, missing credentials, unsupported source). */
export class PermanentJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentJobError";
  }
}

/** Not a failure: run this job again later without spending an attempt (e.g. resource busy). */
export class RescheduleJobError extends Error {
  readonly delayMs: number;
  constructor(delayMs: number, message = "Rescheduled") {
    super(message);
    this.name = "RescheduleJobError";
    this.delayMs = delayMs;
  }
}

export interface EnqueueOptions {
  runAt?: Date;
  /** At most one active (queued/running) job per key. */
  dedupeKey?: string;
  workspaceId?: string | null;
  maxAttempts?: number;
}

export interface EnqueuedJob extends Job {
  /** True when an active job with the same dedupeKey already existed and was returned instead. */
  deduped: boolean;
}

/** `timestamp without time zone` columns hold UTC; compare against UTC "now" regardless of session time zone. */
const NOW_UTC = Prisma.raw("timezone('utc', now())");

/** A lock not refreshed for this long means the worker is gone. Handlers heartbeat every 30 s. */
export const LOCK_TIMEOUT_MS = Number(process.env.JOBS_LOCK_TIMEOUT_MS) || 5 * 60_000;
const HEARTBEAT_MS = 30_000;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 60 * 60_000;

export function defaultWorkerId(prefix = "worker"): string {
  return `${prefix}:${os.hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
}

/** Delay before retry n (1-based attempts already made): base·2^(n-1), capped, with "equal jitter" (50–100%). */
export function jobBackoffMs(attempts: number, random: () => number = Math.random): number {
  const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1));
  return Math.round(ceiling / 2 + random() * (ceiling / 2));
}

function truncate(message: string, max = 1000): string {
  const oneLine = message.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

export async function enqueue<P extends Record<string, unknown>>(
  type: string,
  payload: P,
  options: EnqueueOptions = {}
): Promise<EnqueuedJob> {
  const data = {
    type,
    payload: payload as Prisma.InputJsonValue,
    runAt: options.runAt ?? new Date(),
    dedupeKey: options.dedupeKey ?? null,
    workspaceId: options.workspaceId ?? null,
    maxAttempts: Math.max(1, options.maxAttempts ?? 5),
  };

  if (!data.dedupeKey) {
    const job = await prisma.job.create({ data });
    return { ...job, deduped: false };
  }

  // Insert-or-return-existing. A finished job clears its key, so the existing row may disappear
  // between the two statements; try again in that case.
  for (let attempt = 0; attempt < 3; attempt++) {
    const [created] = await prisma.job.createManyAndReturn({ data: [data], skipDuplicates: true });
    if (created) return { ...created, deduped: false };

    const existing = await prisma.job.findUnique({ where: { dedupeKey: data.dedupeKey } });
    if (existing) {
      // An earlier request wins: a manual sync pulls a later scheduled run forward.
      if (existing.status === "queued" && data.runAt < existing.runAt) {
        const moved = await prisma.job.updateMany({
          where: { id: existing.id, status: "queued" },
          data: { runAt: data.runAt },
        });
        if (moved.count === 1) existing.runAt = data.runAt;
      }
      return { ...existing, deduped: true };
    }
  }
  throw new Error(`Could not enqueue ${type} with dedupe key ${data.dedupeKey}`);
}

/** Claim up to `limit` due jobs of the given types for this worker. */
export async function claimJobs(input: { workerId: string; limit?: number; types: string[] }): Promise<Job[]> {
  if (input.types.length === 0) return [];
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE jobs
       SET status = 'running', locked_at = ${NOW_UTC}, locked_by = ${input.workerId},
           attempts = attempts + 1, updated_at = ${NOW_UTC}
     WHERE id IN (
       SELECT id FROM jobs
        WHERE status = 'queued' AND run_at <= ${NOW_UTC} AND type = ANY(${input.types}::text[])
        ORDER BY run_at, created_at
        LIMIT ${input.limit ?? 1}
        FOR UPDATE SKIP LOCKED)
    RETURNING id`;
  if (rows.length === 0) return [];
  return prisma.job.findMany({ where: { id: { in: rows.map(r => r.id) } }, orderBy: { runAt: "asc" } });
}

/** Claim one specific queued job now (ignores run_at), e.g. to start a manual sync straight away. */
export async function claimJobById(jobId: string, workerId: string): Promise<Job | null> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE jobs
       SET status = 'running', locked_at = ${NOW_UTC}, locked_by = ${workerId},
           attempts = attempts + 1, updated_at = ${NOW_UTC}
     WHERE id IN (SELECT id FROM jobs WHERE id = ${jobId}::uuid AND status = 'queued' FOR UPDATE SKIP LOCKED)
    RETURNING id`;
  if (rows.length === 0) return null;
  return prisma.job.findUnique({ where: { id: jobId } });
}

async function heartbeat(jobId: string, workerId: string) {
  await prisma.$executeRaw`
    UPDATE jobs SET locked_at = ${NOW_UTC}, updated_at = ${NOW_UTC}
     WHERE id = ${jobId}::uuid AND locked_by = ${workerId} AND status = 'running'`;
}

export async function completeJob(job: Job, workerId: string): Promise<void> {
  await prisma.job.updateMany({
    where: { id: job.id, lockedBy: workerId, status: "running" },
    data: { status: "succeeded", finishedAt: new Date(), lockedAt: null, lockedBy: null, dedupeKey: null, lastError: null },
  });
}

export type FailOutcome = "retry" | "dead" | "failed" | "rescheduled";

/** Record a failed attempt: retry with backoff, or finish as dead/failed. */
export async function failJob(job: Job, workerId: string, err: unknown): Promise<FailOutcome> {
  const where = { id: job.id, lockedBy: workerId, status: "running" };
  const message = truncate(err instanceof Error ? err.message : String(err));

  if (err instanceof RescheduleJobError) {
    await prisma.job.updateMany({
      where,
      data: {
        status: "queued",
        runAt: new Date(Date.now() + err.delayMs),
        attempts: { decrement: 1 },
        lockedAt: null,
        lockedBy: null,
      },
    });
    return "rescheduled";
  }

  const permanent = err instanceof PermanentJobError;
  if (permanent || job.attempts >= job.maxAttempts) {
    const status = permanent ? "failed" : "dead";
    await prisma.job.updateMany({
      where,
      data: { status, lastError: message, finishedAt: new Date(), lockedAt: null, lockedBy: null, dedupeKey: null },
    });
    return status;
  }

  await prisma.job.updateMany({
    where,
    data: {
      status: "queued",
      lastError: message,
      runAt: new Date(Date.now() + jobBackoffMs(job.attempts)),
      lockedAt: null,
      lockedBy: null,
    },
  });
  return "retry";
}

/** Put jobs whose worker vanished back in the queue (or mark them dead when out of attempts). */
export async function recoverStuckJobs(lockTimeoutMs = LOCK_TIMEOUT_MS): Promise<number> {
  const seconds = Math.max(1, Math.round(lockTimeoutMs / 1000));
  return prisma.$executeRaw`
    UPDATE jobs
       SET status      = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
           finished_at = CASE WHEN attempts >= max_attempts THEN ${NOW_UTC} ELSE NULL END,
           dedupe_key  = CASE WHEN attempts >= max_attempts THEN NULL ELSE dedupe_key END,
           last_error  = 'Lock expired: the worker stopped before finishing attempt ' || attempts || '.',
           locked_at = NULL, locked_by = NULL, run_at = ${NOW_UTC}, updated_at = ${NOW_UTC}
     WHERE status = 'running' AND locked_at < ${NOW_UTC} - make_interval(secs => ${seconds})`;
}

export interface RunSummary {
  claimed: number;
  succeeded: number;
  retried: number;
  rescheduled: number;
  failed: number;
  dead: number;
  recovered: number;
}

function emptySummary(): RunSummary {
  return { claimed: 0, succeeded: 0, retried: 0, rescheduled: 0, failed: 0, dead: 0, recovered: 0 };
}

/** Run one claimed job to completion and record the outcome. Never throws. */
export async function executeJob(job: Job, workerId: string): Promise<"succeeded" | FailOutcome> {
  const handler = getJobHandler(job.type);
  const beat = setInterval(() => {
    heartbeat(job.id, workerId).catch(() => undefined);
  }, HEARTBEAT_MS);
  beat.unref?.();
  try {
    if (!handler) throw new PermanentJobError(`No handler registered for job type "${job.type}"`);
    await handler(job.payload as Record<string, unknown>, { job, workerId });
    await completeJob(job, workerId);
    return "succeeded";
  } catch (err) {
    if (!(err instanceof RescheduleJobError)) {
      console.error(`[Jobs] ${job.type} ${job.id} attempt ${job.attempts}/${job.maxAttempts} failed:`, err instanceof Error ? err.message : err);
    }
    try {
      return await failJob(job, workerId, err);
    } catch (recordErr) {
      // The lock will expire and recoverStuckJobs retries it.
      console.error(`[Jobs] Could not record failure of ${job.id}:`, recordErr);
      return "retry";
    }
  } finally {
    clearInterval(beat);
  }
}

function tally(summary: RunSummary, outcome: "succeeded" | FailOutcome) {
  if (outcome === "succeeded") summary.succeeded++;
  else if (outcome === "retry") summary.retried++;
  else if (outcome === "rescheduled") summary.rescheduled++;
  else if (outcome === "failed") summary.failed++;
  else summary.dead++;
}

/**
 * Claim and run due jobs until none are left or the budget is spent. A job that starts inside the
 * budget runs to completion, so give the host some headroom (Vercel: maxDuration > budget).
 */
export async function runDueJobs(input: {
  budgetMs: number;
  workerId: string;
  concurrency?: number;
  types?: string[];
}): Promise<RunSummary> {
  const summary = emptySummary();
  const deadline = Date.now() + input.budgetMs;
  summary.recovered = await recoverStuckJobs();
  const types = input.types ?? registeredJobTypes();

  while (Date.now() < deadline) {
    const jobs = await claimJobs({ workerId: input.workerId, limit: input.concurrency ?? 1, types });
    if (jobs.length === 0) break;
    summary.claimed += jobs.length;
    const outcomes = await Promise.all(jobs.map(job => executeJob(job, input.workerId)));
    outcomes.forEach(o => tally(summary, o));
  }
  return summary;
}

/** Run one specific job now if it is still queued (another worker may already have it). */
export async function runJobById(jobId: string, workerId: string): Promise<"succeeded" | FailOutcome | "not_claimed"> {
  const job = await claimJobById(jobId, workerId);
  if (!job) return "not_claimed";
  return executeJob(job, workerId);
}
