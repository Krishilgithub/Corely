/**
 * Background jobs (CON-04). Postgres is the queue; three runners share the same code:
 *  - GET/POST /api/cron/run  (Vercel Cron, Supabase pg_cron → pg_net) — runCron()
 *  - workers/index.ts        (long-running loop for Docker/self-hosting) — runCron() in a loop
 *  - the sync route          (starts a just-queued manual sync right after responding) — runJobById()
 * See learning/12-jobs-pipeline.md.
 */

import { registerBuiltInJobHandlers } from "./handlers";
import { runDueJobs, type RunSummary } from "./queue";
import { schedulerTick, type SchedulerTickResult } from "./scheduler";

export * from "./queue";
export { registerJobHandler, registeredJobTypes, type JobHandler, type JobHandlerContext } from "./registry";
export { registerBuiltInJobHandlers } from "./handlers";
export { enqueueSourceSync, sourceSyncDedupeKey, SOURCE_SYNC_JOB, PROJECTS_REFRESH_JOB, type SourceSyncPayload } from "./source-sync";
export { schedulerTick, cleanupJobs, SCHEDULER_TICK_JOB, JOBS_CLEANUP_JOB } from "./scheduler";
export { SYNCABLE_SOURCE_TYPES, isSyncableSourceType, type ConnectorSync, type ConnectorSyncContext, type ConnectorSyncResult } from "./connectors";

export interface CronResult {
  scheduler: SchedulerTickResult;
  jobs: RunSummary;
  durationMs: number;
}

/** One runner pass: scheduler tick, then due jobs until the budget is spent. */
export async function runCron(input: { budgetMs: number; workerId: string; concurrency?: number }): Promise<CronResult> {
  const started = Date.now();
  registerBuiltInJobHandlers();
  const scheduler = await schedulerTick();
  const jobs = await runDueJobs({
    budgetMs: Math.max(0, input.budgetMs - (Date.now() - started)),
    workerId: input.workerId,
    concurrency: input.concurrency,
  });
  return { scheduler, jobs, durationMs: Date.now() - started };
}
