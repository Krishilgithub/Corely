/**
 * Job handlers owned by the Google connectors. Called once from lib/jobs/handlers.ts.
 *
 *  - google.drive_watch_renew: keeps each Drive source's changes.watch push channel alive. The Drive
 *    sync queues it (one per source, deduped) for a day before the channel expires; the handler
 *    renews the channel and reschedules itself. It ends when the source is deleted or push is off.
 *  - google.gmail_watch_renew: the same for a Gmail source's users.watch (Pub/Sub push), when
 *    GMAIL_PUBSUB_TOPIC is set.
 *  - google.drive_continue: a full Drive listing stops at its time budget (CONNECTOR_SYNC_BUDGET_MS,
 *    a Vercel function has 300 s) with its position saved. A minute later, once that sync has finished
 *    and released its dedupe key, this queues the next `source.sync`, which resumes the listing.
 */
import { prisma } from "@/lib/db";
import { registerJobHandler } from "../registry";
import { enqueue, RescheduleJobError } from "../queue";
import { enqueueSourceSync } from "../source-sync";
import {
  DRIVE_CONTINUE_JOB,
  DRIVE_WATCH_RENEW_JOB,
  GMAIL_WATCH_RENEW_JOB,
  type DriveWatchRenewPayload,
  type GmailWatchRenewPayload,
} from "@/modules/sources/connectors/google-jobs";

const CONTINUE_DELAY_MS = 60_000;

export async function scheduleDriveContinuation(source: { id: string; workspaceId: string }, delayMs = CONTINUE_DELAY_MS): Promise<void> {
  await enqueue(DRIVE_CONTINUE_JOB, { sourceId: source.id }, {
    dedupeKey: `${DRIVE_CONTINUE_JOB}:${source.id}`,
    workspaceId: source.workspaceId,
    runAt: new Date(Date.now() + delayMs),
    maxAttempts: 3,
  });
}

export async function handleDriveContinue(payload: { sourceId?: string }): Promise<void> {
  if (!payload?.sourceId) return;
  const source = await prisma.source.findUnique({ where: { id: payload.sourceId }, select: { id: true, workspaceId: true, type: true } });
  if (!source || source.type !== "google_drive") return;
  const job = await enqueueSourceSync(source, "schedule");
  // The previous run is still finishing: try again shortly so the continuation is not lost.
  if (job.deduped && job.status === "running") throw new RescheduleJobError(CONTINUE_DELAY_MS, "Sync still running");
}

export function register(): void {
  registerJobHandler<DriveWatchRenewPayload>(DRIVE_WATCH_RENEW_JOB, async payload => {
    // Loaded lazily: googleapis is large and only these jobs need it.
    const { handleDriveWatchRenew } = await import("@/modules/sources/connectors/google-drive");
    await handleDriveWatchRenew(payload);
  });
  registerJobHandler<GmailWatchRenewPayload>(GMAIL_WATCH_RENEW_JOB, async payload => {
    const { handleGmailWatchRenew } = await import("@/modules/sources/connectors/gmail-push");
    await handleGmailWatchRenew(payload);
  });
  registerJobHandler<{ sourceId?: string }>(DRIVE_CONTINUE_JOB, handleDriveContinue);
}
