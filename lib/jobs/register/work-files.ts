/**
 * Job and event handlers for Asana, Dropbox and Box (Wave 3b agent D5). Called once from lib/jobs/handlers.ts.
 *
 * `work-files.continue_sync`: an Asana/Dropbox/Box sync stops at its time budget (a Vercel function has
 * 300 s) with its cursor saved and schedules this job; a minute later, once that sync has finished and
 * released its dedupe key, the job queues the next `source.sync`, so a large first backfill keeps going
 * instead of waiting for the next hourly schedule.
 */
import { prisma } from "@/lib/db";
import { registerJobHandler } from "../registry";
import { enqueue, RescheduleJobError } from "../queue";
import { enqueueSourceSync } from "../source-sync";

export const WORK_FILES_CONTINUE_JOB = "work-files.continue_sync";
const CONTINUE_DELAY_MS = 60_000;
const TYPES = new Set(["asana", "dropbox", "box"]);

export async function scheduleWorkFilesContinuation(source: { id: string; workspaceId: string }, delayMs = CONTINUE_DELAY_MS): Promise<void> {
  await enqueue(WORK_FILES_CONTINUE_JOB, { sourceId: source.id }, {
    dedupeKey: `${WORK_FILES_CONTINUE_JOB}:${source.id}`,
    workspaceId: source.workspaceId,
    runAt: new Date(Date.now() + delayMs),
    maxAttempts: 3,
  });
}

export async function handleWorkFilesContinue(payload: { sourceId?: string }): Promise<void> {
  if (!payload?.sourceId) return;
  const source = await prisma.source.findUnique({
    where: { id: payload.sourceId },
    select: { id: true, workspaceId: true, type: true },
  });
  if (!source || !TYPES.has(source.type)) return;
  const job = await enqueueSourceSync(source, "schedule");
  // The previous sync is still running: try again shortly so the continuation is not lost.
  if (job.deduped && job.status === "running") throw new RescheduleJobError(CONTINUE_DELAY_MS, "Sync still running");
}

export function register(): void {
  registerJobHandler(WORK_FILES_CONTINUE_JOB, handleWorkFilesContinue);
}
