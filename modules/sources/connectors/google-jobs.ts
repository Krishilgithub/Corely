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

/** Keeps a Gmail source's users.watch (Pub/Sub push) alive: renews it a day before it expires. */
export const GMAIL_WATCH_RENEW_JOB = "google.gmail_watch_renew";

export function gmailWatchRenewDedupeKey(sourceId: string): string {
  return `${GMAIL_WATCH_RENEW_JOB}:${sourceId}`;
}

export interface GmailWatchRenewPayload {
  sourceId: string;
}

/** Continues a large Drive full listing that stopped at its time budget (see google-drive.ts). */
export const DRIVE_CONTINUE_JOB = "google.drive_continue";
