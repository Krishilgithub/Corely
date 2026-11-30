import { registerJobHandler } from "./registry";
import { register as registerGoogleJobs } from "./register/google";
import { register as registerSlackNotionJobs } from "./register/slack-notion";
import { register as registerGitHubLinearJobs } from "./register/github-linear";
import { register as registerComplianceJobs } from "./register/compliance";
import { register as registerBillingJobs } from "./register/billing";
import { register as registerWorkflowJobs } from "./register/workflows";
import { register as registerMemoryInsightJobs } from "./register/memory-insights";
import { register as registerBotJobs } from "./register/bots";
import { register as registerAtlassianJobs } from "./register/atlassian";
import { register as registerCrmJobs } from "./register/crm";
import { register as registerMicrosoftJobs } from "./register/microsoft";
import { register as registerSupportMessagingJobs } from "./register/support-messaging";
import { register as registerWorkFilesJobs } from "./register/work-files";
import { dispatchEvent, EVENTS_DISPATCH_JOB } from "@/lib/events";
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
  // Per-area handlers (each area owns its file in ./register/).
  registerGoogleJobs();
  registerSlackNotionJobs();
  registerGitHubLinearJobs();
  registerComplianceJobs();
  registerBillingJobs();
  registerWorkflowJobs();
  registerMemoryInsightJobs();
  registerBotJobs();
  registerAtlassianJobs();
  registerCrmJobs();
  registerMicrosoftJobs();
  registerSupportMessagingJobs();
  registerWorkFilesJobs();
  // Domain events fan out to the handlers the areas above registered (lib/events.ts).
  registerJobHandler(EVENTS_DISPATCH_JOB, async (_payload, ctx) => dispatchEvent(ctx.job));
}
