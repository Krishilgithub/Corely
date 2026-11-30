/**
 * Job and event handlers owned by C6 (workflow engine, actions, approvals — AI-03 / AI-18).
 * Called once from lib/jobs/handlers.ts.
 *
 *   workflows.run       execute (or resume) one WorkflowRun — queued by startRun / resumeRun
 *   workflows.schedule  start due scheduled workflows, then re-queue itself for the next one
 *   approvals.expire    expire overdue approvals (fails their runs), then re-queue for the next
 *   events              source.synced, memory.created, insight.created, approval.decided,
 *                       workflow.completed → start matching event-triggered workflows
 */
import { registerJobHandler } from "../registry";
import { registerEventHandler } from "@/lib/events";
import { handleWorkflowRunJob, WORKFLOW_RUN_JOB } from "@/lib/workflows/engine";
import { ensureSchedulerQueued, handleWorkflowEvent, schedulerJob, WORKFLOW_SCHEDULE_JOB } from "@/lib/workflows/triggers";
import { APPROVALS_EXPIRE_JOB, expireApprovals } from "@/lib/workflows/approvals";
import { WORKFLOW_EVENTS } from "@/lib/workflows/definition";

export function register(): void {
  registerJobHandler<{ runId?: unknown }>(WORKFLOW_RUN_JOB, async (payload, ctx) => handleWorkflowRunJob(payload, ctx.job));
  registerJobHandler(WORKFLOW_SCHEDULE_JOB, async () => schedulerJob());
  registerJobHandler(APPROVALS_EXPIRE_JOB, async () => expireApprovals());

  for (const event of WORKFLOW_EVENTS) {
    registerEventHandler(event.value, "workflows.trigger", async (payload, meta) => {
      await handleWorkflowEvent(payload, meta);
    });
  }

  // Restart the scheduler chain when a runner starts (a fresh deployment, or a broken chain).
  if (!process.env.VITEST) {
    void (async () => {
      try {
        const { prisma } = await import("@/lib/db");
        const next = await prisma.workflow.findFirst({ where: { enabled: true, nextRunAt: { not: null } }, orderBy: { nextRunAt: "asc" }, select: { nextRunAt: true } });
        if (next?.nextRunAt) await ensureSchedulerQueued(next.nextRunAt);
      } catch (err) {
        console.warn("[workflows] could not queue the scheduler:", err instanceof Error ? err.message : "error");
      }
    })();
  }
}
