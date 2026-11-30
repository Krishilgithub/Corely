/**
 * Job handlers for Jira and Confluence (Wave 3b agent D1). Called once from lib/jobs/handlers.ts.
 *
 * `atlassian.continue_sync`: a Jira/Confluence sync stops after its time budget (a Vercel function
 * has 300 s) with its cursor saved and schedules this job; a minute later, once that sync has
 * finished and released its dedupe key, the job queues the next `source.sync`, so a large backfill
 * keeps going instead of waiting for the next hourly schedule. Jira webhook refreshes ride on the
 * scheduled syncs (modules/sources/connectors/atlassian-webhooks.ts), so they need no job here.
 */
import { prisma } from "@/lib/db";
import { registerJobHandler } from "../registry";
import { enqueue, RescheduleJobError } from "../queue";
import { enqueueSourceSync } from "../source-sync";

export const ATLASSIAN_CONTINUE_JOB = "atlassian.continue_sync";
const CONTINUE_DELAY_MS = 60_000;

export async function scheduleAtlassianContinuation(source: { id: string; workspaceId: string }, delayMs = CONTINUE_DELAY_MS): Promise<void> {
  await enqueue(ATLASSIAN_CONTINUE_JOB, { sourceId: source.id }, {
    dedupeKey: `${ATLASSIAN_CONTINUE_JOB}:${source.id}`,
    workspaceId: source.workspaceId,
    runAt: new Date(Date.now() + delayMs),
    maxAttempts: 3,
  });
}

export async function handleAtlassianContinue(payload: { sourceId?: string }): Promise<void> {
  if (!payload?.sourceId) return;
  const source = await prisma.source.findUnique({
    where: { id: payload.sourceId },
    select: { id: true, workspaceId: true, type: true },
  });
  if (!source || (source.type !== "jira" && source.type !== "confluence")) return;
  const job = await enqueueSourceSync(source, "schedule");
  // The first sync is still running: try again shortly so its continuation is not lost.
  if (job.deduped && job.status === "running") throw new RescheduleJobError(CONTINUE_DELAY_MS, "Sync still running");
}

export function register(): void {
  registerJobHandler(ATLASSIAN_CONTINUE_JOB, handleAtlassianContinue);
}
