import { prisma } from "@/lib/db";
import { isTransientError } from "@/lib/retry";
import { startSyncRun, finishSyncRun, truncateError, type SyncTrigger } from "@/modules/sources/pipeline";
import { enqueue, PermanentJobError, RescheduleJobError, LOCK_TIMEOUT_MS, type EnqueuedJob } from "./queue";
import { loadConnectorSync, isSyncableSourceType } from "./connectors";
import type { JobHandlerContext } from "./registry";
import { applyConnectDefaults, isConnectorOff } from "@/lib/connector-policy-server";
import { isDemoSourceConfig } from "@/lib/demo/flags";

export const SOURCE_SYNC_JOB = "source.sync";
export const PROJECTS_REFRESH_JOB = "projects.refresh";

export interface SourceSyncPayload {
  sourceId: string;
  trigger: SyncTrigger;
  hint?: unknown;
}

/** How long a just-connected source waits for its setup sheet before the first sync starts. */
export const SETUP_WINDOW_MS = 3 * 60_000;

export function sourceSyncDedupeKey(sourceId: string): string {
  return `${SOURCE_SYNC_JOB}:${sourceId}`;
}

/**
 * Queue a sync of one source. At most one sync per source is queued or running at a time: asking
 * again returns that job (and pulls it forward if the new request is sooner).
 */
export async function enqueueSourceSync(
  source: { id: string; workspaceId: string },
  trigger: SyncTrigger,
  options: { runAt?: Date; hint?: unknown } = {}
): Promise<EnqueuedJob> {
  if (trigger === "connect") {
    // A new source: apply the admin's default visibility and schedule (lib/connector-policy.ts), and
    // give the person a few minutes in the setup sheet to choose what to index and who sees it.
    // "Start sync" there (POST /sync) pulls this job forward; otherwise it runs once the window ends.
    await applyConnectDefaults(source.id);
  }
  const runAt = options.runAt ?? (trigger === "connect" ? new Date(Date.now() + SETUP_WINDOW_MS) : undefined);
  const payload: Record<string, unknown> = { sourceId: source.id, trigger };
  if (options.hint !== undefined) payload.hint = options.hint;
  return enqueue(SOURCE_SYNC_JOB, payload, {
    dedupeKey: sourceSyncDedupeKey(source.id),
    workspaceId: source.workspaceId,
    runAt,
    maxAttempts: 3,
  });
}

/** Message stored on runs that died without finishing. */
export const INTERRUPTED_RUN_MESSAGE =
  "This sync stopped without finishing (the worker restarted or timed out). It will run again on the next schedule.";

/**
 * The `source.sync` handler: wraps the connector in a SyncRun so every outcome is recorded — including
 * failures before the connector's own try/catch (missing or revoked tokens, CON-12). Transient errors
 * (429/5xx/network) are rethrown so the queue retries with backoff; anything else fails the job at once.
 */
export async function handleSourceSync(payload: SourceSyncPayload, ctx: JobHandlerContext): Promise<void> {
  if (!payload?.sourceId) throw new PermanentJobError("source.sync payload needs a sourceId");
  const source = await prisma.source.findUnique({
    where: { id: payload.sourceId },
    select: { id: true, type: true, workspaceId: true, config: true },
  });
  if (!source) return; // deleted since it was queued: nothing to do

  // An admin turned this connector off: its sources pause (their data stays) until it's back on.
  if (await isConnectorOff(source.workspaceId, source.type)) {
    console.info(`[source.sync] ${source.type} is turned off by the workspace policy; skipping ${source.id}`);
    return;
  }

  // Another live sync of the same source (only possible if one was queued without the dedupe key).
  const other = await prisma.job.findFirst({
    where: {
      type: SOURCE_SYNC_JOB,
      status: "running",
      id: { not: ctx.job.id },
      lockedAt: { gt: new Date(Date.now() - LOCK_TIMEOUT_MS) },
      payload: { path: ["sourceId"], equals: source.id },
    },
    select: { id: true },
  });
  if (other) throw new RescheduleJobError(60_000, "Another sync of this source is running");

  // Runs still marked running belong to workers that died; close them before starting a new one.
  const orphans = await prisma.syncRun.findMany({
    where: { sourceId: source.id, status: "running" },
    select: { id: true },
  });
  for (const orphan of orphans) {
    await finishSyncRun(orphan.id, { status: "failed", error: INTERRUPTED_RUN_MESSAGE });
  }

  const trigger: SyncTrigger = payload.trigger ?? "manual";
  const run = await startSyncRun({ sourceId: source.id, trigger });

  try {
    // Demo sources (lib/demo) replay sample data through the same pipeline instead of calling the tool.
    const sync = isDemoSourceConfig(source.config)
      ? (await import("@/lib/demo")).syncDemoSource
      : await loadConnectorSync(source.type);
    if (!sync) throw new PermanentJobError(`Syncing "${source.type}" sources is not supported.`);

    const result = (await sync(source.id, { runId: run.id, trigger, hint: payload.hint })) || {};

    // Legacy connectors report failure by setting the source to "error" instead of throwing.
    const [after, runRow] = await Promise.all([
      prisma.source.findUnique({ where: { id: source.id }, select: { status: true, errorMessage: true } }),
      prisma.syncRun.findUnique({ where: { id: run.id }, select: { itemsFailed: true } }),
    ]);
    if (!after) return; // source deleted mid-sync (runs cascade with it)

    if (result.status === "failed" || after.status === "error") {
      await finishSyncRun(run.id, { status: "failed", error: result.error ?? after.errorMessage ?? "Sync failed" });
    } else {
      const status = result.status ?? ((runRow?.itemsFailed ?? 0) > 0 ? "partial" : "succeeded");
      // finishSyncRun emits `source.synced`; project matching, memory and insights react to that event
      // (lib/jobs/register/memory-insights.ts), so no separate projects.refresh job is queued here.
      await finishSyncRun(run.id, { status, error: result.error ?? null });
    }
  } catch (err) {
    const message = truncateError(err instanceof Error ? err.message : String(err)) ?? "Sync failed";
    const exists = await prisma.syncRun.findUnique({ where: { id: run.id }, select: { id: true } });
    if (exists) await finishSyncRun(run.id, { status: "failed", error: message });
    if (err instanceof PermanentJobError || !isTransientError(err)) {
      throw err instanceof PermanentJobError ? err : new PermanentJobError(message);
    }
    throw err;
  }
}

/**
 * Legacy `projects.refresh` handler, kept so jobs queued before the event pipeline still drain.
 * Nothing enqueues it any more (source.synced → memory.pipeline does this work incrementally).
 */
export async function handleProjectsRefresh(payload: { workspaceId?: string }): Promise<void> {
  if (!payload?.workspaceId) throw new PermanentJobError("projects.refresh payload needs a workspaceId");
  const { refreshWorkspaceProjects } = await import("@/lib/project-matching");
  await refreshWorkspaceProjects(payload.workspaceId);
  const { extractWorkspaceProjectMemory } = await import("@/lib/project-memory");
  await extractWorkspaceProjectMemory(payload.workspaceId);
}

export { isSyncableSourceType };
