import type { SyncTrigger } from "@/modules/sources/pipeline";

/**
 * Which function syncs which source type. The `source.sync` job handler owns the SyncRun and passes
 * its id; connectors on the shared pipeline (Wave 2) use `ctx.runId` for upsertDocument/purgeUnseen
 * and must NOT call startSyncRun/finishSyncRun themselves. Legacy connectors ignore the context.
 */
export interface ConnectorSyncContext {
  runId: string;
  trigger: SyncTrigger;
  /** Webhook detail (e.g. the Notion entity that changed) for targeted syncs; may be absent. */
  hint?: unknown;
}

/** Optional result. Without one, the run is "partial" if any item failed, else "succeeded". */
export interface ConnectorSyncResult {
  status?: "succeeded" | "partial" | "failed";
  error?: string | null;
}

export type ConnectorSync = (sourceId: string, ctx: ConnectorSyncContext) => Promise<ConnectorSyncResult | void>;

const loaders: Record<string, () => Promise<ConnectorSync>> = {
  google_drive: async () => (await import("@/modules/sources/connectors/google-drive")).syncGoogleDrive,
  notion: async () => (await import("@/modules/sources/connectors/notion")).syncNotion,
  gmail: async () => (await import("@/modules/sources/connectors/gmail")).syncGmail,
  github: async () => (await import("@/modules/sources/connectors/github")).syncGitHub,
  slack: async () => (await import("@/modules/sources/connectors/slack")).syncSlack,
  linear: async () => (await import("@/modules/sources/connectors/linear")).syncLinear,
  google_calendar: async () => (await import("@/modules/sources/connectors/google-calendar")).syncGoogleCalendar,
};

/** Source types the scheduler and the sync route can sync (uploads have nothing to sync). */
export const SYNCABLE_SOURCE_TYPES = Object.keys(loaders);

export function isSyncableSourceType(type: string): boolean {
  return Object.prototype.hasOwnProperty.call(loaders, type);
}

export async function loadConnectorSync(type: string): Promise<ConnectorSync | null> {
  return isSyncableSourceType(type) ? loaders[type]() : null;
}
