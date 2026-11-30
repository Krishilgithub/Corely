/**
 * Job handlers owned by B1 (Google connectors). Called once from lib/jobs/handlers.ts.
 *
 *  - google.drive_watch_renew: keeps each Drive source's changes.watch push channel alive. The Drive
 *    sync queues it (one per source, deduped) for a day before the channel expires; the handler
 *    renews the channel and reschedules itself. It ends when the source is deleted or push is off.
 */
import { registerJobHandler } from "../registry";
import { DRIVE_WATCH_RENEW_JOB, type DriveWatchRenewPayload } from "@/modules/sources/connectors/google-jobs";

export function register(): void {
  registerJobHandler<DriveWatchRenewPayload>(DRIVE_WATCH_RENEW_JOB, async payload => {
    // Loaded lazily: googleapis is large and only this job needs it.
    const { handleDriveWatchRenew } = await import("@/modules/sources/connectors/google-drive");
    await handleDriveWatchRenew(payload);
  });
}
