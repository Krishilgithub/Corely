import { registerJobHandler } from "./registry";
import { handleSourceSync, handleProjectsRefresh, SOURCE_SYNC_JOB, PROJECTS_REFRESH_JOB, type SourceSyncPayload } from "./source-sync";
import { schedulerTick, cleanupJobs, SCHEDULER_TICK_JOB, JOBS_CLEANUP_JOB } from "./scheduler";

let registered = false;

/**
 * Register every job handler this app knows. Every runner calls this first (cron route, worker,
 * inline kick from the sync route), so a type registered here can run anywhere.
 * Other areas: add your `registerJobHandler("<area>.<job>", handler)` line below.
 */
export function registerBuiltInJobHandlers(): void {
  if (registered) return;
  registered = true;
  registerJobHandler<SourceSyncPayload>(SOURCE_SYNC_JOB, handleSourceSync);
  registerJobHandler(PROJECTS_REFRESH_JOB, handleProjectsRefresh);
  registerJobHandler(SCHEDULER_TICK_JOB, async () => {
    await schedulerTick();
  });
  registerJobHandler(JOBS_CLEANUP_JOB, async () => {
    await cleanupJobs();
  });
}
