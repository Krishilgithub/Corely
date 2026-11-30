/**
 * Job and event handlers for WhatsApp Business, Zendesk and Intercom (Wave 3b agent D4). Called once from lib/jobs/handlers.ts.
 *
 * `support-messaging.continue_sync`: a Zendesk/Intercom sync stops at its time budget with its cursors
 * saved, and a WhatsApp sync that finishes while new webhook messages are waiting in its inbox needs
 * another pass. Either way the connector schedules this job; a little later, once the current sync has
 * finished and released its dedupe key, it queues the next `source.sync`.
 */
import { prisma } from "@/lib/db";
import { registerJobHandler } from "../registry";
import { enqueue, RescheduleJobError } from "../queue";
import { enqueueSourceSync } from "../source-sync";

export const SUPPORT_CONTINUE_SYNC_JOB = "support-messaging.continue_sync";
export const SUPPORT_SOURCE_TYPES = ["whatsapp", "zendesk", "intercom"] as const;
const CONTINUE_DELAY_MS = 45_000;

export async function scheduleSupportContinuation(source: { id: string; workspaceId: string }, delayMs = CONTINUE_DELAY_MS): Promise<void> {
  await enqueue(
    SUPPORT_CONTINUE_SYNC_JOB,
    { sourceId: source.id },
    {
      dedupeKey: `${SUPPORT_CONTINUE_SYNC_JOB}:${source.id}`,
      workspaceId: source.workspaceId,
      runAt: new Date(Date.now() + delayMs),
      maxAttempts: 3,
    }
  );
}

export async function handleSupportContinueSync(payload: { sourceId?: string }): Promise<void> {
  if (!payload?.sourceId) return;
  const source = await prisma.source.findUnique({
    where: { id: payload.sourceId },
    select: { id: true, workspaceId: true, type: true },
  });
  if (!source || !(SUPPORT_SOURCE_TYPES as readonly string[]).includes(source.type)) return;
  const job = await enqueueSourceSync(source, source.type === "whatsapp" ? "webhook" : "schedule");
  // The previous sync is still running: try again shortly so the continuation is not lost.
  if (job.deduped && job.status === "running") throw new RescheduleJobError(CONTINUE_DELAY_MS, "Sync still running");
}

export function register(): void {
  registerJobHandler(SUPPORT_CONTINUE_SYNC_JOB, handleSupportContinueSync);
}
