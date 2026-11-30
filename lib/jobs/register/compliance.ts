/**
 * Job handlers owned by B6 (compliance, ENT-18). Called once from lib/jobs/handlers.ts.
 *
 *   retention.sweep   nightly (02:15 UTC): apply each workspace's retention settings, expire exports.
 *                     Self-rescheduling: each run queues the next night's run with a per-day dedupe
 *                     key; register() also makes sure one is queued (so a fresh deployment starts it).
 *   export.build      build a user or workspace export ZIP (queued by POST /api/exports).
 *   workspace.purge   delete a workspace whose 30-day grace period is over (queued on request).
 */
import { registerJobHandler } from "../registry";
import { enqueue, PermanentJobError } from "../queue";
import { runRetentionSweep } from "@/lib/compliance/retention";
import { EXPORT_BUILD_JOB, runExportJob } from "@/lib/compliance/export-jobs";
import { purgeWorkspace, WORKSPACE_PURGE_JOB } from "@/lib/compliance/workspace-deletion";

export const RETENTION_SWEEP_JOB = "retention.sweep";
const SWEEP_HOUR_UTC = 2;
const SWEEP_MINUTE_UTC = 15;

/** The next sweep time strictly after `now`. */
export function nextSweepAt(now = new Date()): Date {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), SWEEP_HOUR_UTC, SWEEP_MINUTE_UTC));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

export const sweepDedupeKey = (runAt: Date) => `${RETENTION_SWEEP_JOB}:${runAt.toISOString().slice(0, 10)}`;

/** Make sure the next nightly sweep is queued (deduped per day; safe to call often). */
export async function ensureRetentionSweepScheduled(now = new Date()) {
  const runAt = nextSweepAt(now);
  return enqueue(RETENTION_SWEEP_JOB, {}, { runAt, dedupeKey: sweepDedupeKey(runAt), maxAttempts: 3 });
}

export function register(): void {
  registerJobHandler(RETENTION_SWEEP_JOB, async () => {
    try {
      const result = await runRetentionSweep();
      return {
        workspaces: result.workspaces.length,
        chatsDeleted: result.workspaces.reduce((n, w) => n + w.chatsDeleted, 0),
        auditRowsDeleted: result.workspaces.reduce((n, w) => n + w.auditRowsDeleted, 0),
        documentsDeleted: result.workspaces.reduce((n, w) => n + w.documentsDeleted, 0),
        exportsExpired: result.exportsExpired,
      };
    } finally {
      await ensureRetentionSweepScheduled(new Date(Date.now() + 60_000));
    }
  });

  registerJobHandler<{ exportId?: string }>(EXPORT_BUILD_JOB, async (payload, ctx) =>
    runExportJob(payload, { finalAttempt: ctx.job.attempts >= ctx.job.maxAttempts })
  );

  registerJobHandler<{ workspaceId?: string }>(WORKSPACE_PURGE_JOB, async (payload) => {
    if (typeof payload.workspaceId !== "string") throw new PermanentJobError("workspace.purge needs a workspaceId");
    return purgeWorkspace(payload.workspaceId);
  });

  // Bootstrap the nightly sweep on a fresh deployment (not in unit tests, which own their DB rows).
  if (!process.env.VITEST) {
    void ensureRetentionSweepScheduled().catch((err) =>
      console.warn("[compliance] could not queue the retention sweep:", err instanceof Error ? err.message : "error")
    );
  }
}
