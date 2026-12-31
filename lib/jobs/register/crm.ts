/**
 * Job and event handlers for HubSpot and Salesforce (Wave 3b agent D2). Called once from lib/jobs/handlers.ts.
 *
 * `crm.continue_sync`: a HubSpot/Salesforce sync stops after its time budget (a Vercel function has
 * 300 s) with its cursors saved, and schedules this job. A minute later, once that sync has finished and
 * released its dedupe key, the job queues the next `source.sync`, so a large first backfill keeps going
 * instead of waiting for the next scheduled sync.
 *
 * Polling: both sources are on the regular schedule (lib/jobs/scheduler.ts, Source.nextSyncAt).
 * Salesforce sources are created with a 30-minute interval because Noviant does not receive Salesforce
 * change events; HubSpot changes also arrive by webhook (app/api/webhooks/hubspot).
 */
import { prisma } from "@/lib/db";
import { registerJobHandler } from "../registry";
import { enqueue, RescheduleJobError } from "../queue";
import { enqueueSourceSync } from "../source-sync";

export const CRM_CONTINUE_SYNC_JOB = "crm.continue_sync";
const CONTINUE_DELAY_MS = 60_000;
const CRM_TYPES = new Set(["hubspot", "salesforce"]);

export async function scheduleCrmContinuation(source: { id: string; workspaceId: string }, delayMs = CONTINUE_DELAY_MS): Promise<void> {
  await enqueue(CRM_CONTINUE_SYNC_JOB, { sourceId: source.id }, {
    dedupeKey: `${CRM_CONTINUE_SYNC_JOB}:${source.id}`,
    workspaceId: source.workspaceId,
    runAt: new Date(Date.now() + delayMs),
    maxAttempts: 3,
  });
}

export async function handleCrmContinueSync(payload: { sourceId?: string }): Promise<void> {
  if (!payload?.sourceId) return;
  const source = await prisma.source.findUnique({
    where: { id: payload.sourceId },
    select: { id: true, workspaceId: true, type: true },
  });
  if (!source || !CRM_TYPES.has(source.type)) return;
  const job = await enqueueSourceSync(source, "schedule");
  // The previous sync is still running: try again shortly so the continuation is not lost.
  if (job.deduped && job.status === "running") throw new RescheduleJobError(CONTINUE_DELAY_MS, "Sync still running");
}

export function register(): void {
  registerJobHandler(CRM_CONTINUE_SYNC_JOB, handleCrmContinueSync);
}
