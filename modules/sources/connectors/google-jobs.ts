/**
 * Google job types, kept free of heavy imports so lib/jobs/register/google.ts and the connectors can
 * both name them. Handlers live in the connector modules and are loaded lazily.
 */

/** Keeps a Drive source's changes.watch channel alive: renews it a day before it expires. */
export const DRIVE_WATCH_RENEW_JOB = "google.drive_watch_renew";

export function driveWatchRenewDedupeKey(sourceId: string): string {
  return `${DRIVE_WATCH_RENEW_JOB}:${sourceId}`;
}

export interface DriveWatchRenewPayload {
  sourceId: string;
}
