/**
 * Sync schedule choices for a source (Source.scheduleEnabled + Source.syncIntervalMinutes).
 * Shared by POST /api/sources/:id/config and the source settings dialog, so it must stay free of
 * server-only imports. The scheduler (lib/jobs/scheduler.ts) queues a sync when nextSyncAt is due.
 */

export const SYNC_INTERVAL_OPTIONS = [
  { minutes: 15, label: "Every 15 minutes" },
  { minutes: 30, label: "Every 30 minutes" },
  { minutes: 60, label: "Every hour" },
  { minutes: 360, label: "Every 6 hours" },
  { minutes: 1440, label: "Once a day" },
] as const;

export const SYNC_INTERVAL_MINUTES: readonly number[] = SYNC_INTERVAL_OPTIONS.map((o) => o.minutes);

/** Value of the schedule picker: "off" or an interval in minutes as a string. */
export type SchedulePick = "off" | `${number}`;

export function schedulePickOf(source: { scheduleEnabled?: boolean | null; syncIntervalMinutes?: number | null }): SchedulePick {
  if (source.scheduleEnabled === false) return "off";
  return `${source.syncIntervalMinutes || 60}`;
}

/**
 * Label for an interval. Connectors can set intervals that aren't in the picker (Salesforce polls
 * every 30 minutes, WhatsApp has its own), so unknown values still read well.
 */
export function intervalLabel(minutes: number): string {
  const known = SYNC_INTERVAL_OPTIONS.find((o) => o.minutes === minutes);
  if (known) return known.label;
  if (minutes % 1440 === 0) return `Every ${minutes / 1440} days`;
  if (minutes % 60 === 0) return `Every ${minutes / 60} hours`;
  return `Every ${minutes} minutes`;
}

/**
 * When the next scheduled sync is due after someone changes the schedule: one interval after the
 * last sync, or right away when that moment has already passed. Off clears it.
 */
export function nextSyncAfterChange(
  enabled: boolean,
  intervalMinutes: number,
  lastSyncedAt: Date | null,
  now = new Date()
): Date | null {
  if (!enabled) return null;
  if (!lastSyncedAt) return now;
  const due = new Date(lastSyncedAt.getTime() + intervalMinutes * 60_000);
  return due.getTime() < now.getTime() ? now : due;
}
