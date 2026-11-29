import { prisma } from "@/lib/db";
import { isTransientError } from "@/lib/retry";
import { startSyncRun, finishSyncRun, truncateError, type SyncTrigger } from "@/modules/sources/pipeline";
import { enqueue, PermanentJobError, RescheduleJobError, LOCK_TIMEOUT_MS, type EnqueuedJob } from "./queue";
import { loadConnectorSync, isSyncableSourceType } from "./connectors";
import type { JobHandlerContext } from "./registry";

export const SOURCE_SYNC_JOB = "source.sync";
export const PROJECTS_REFRESH_JOB = "projects.refresh";

export interface SourceSyncPayload {
  sourceId: string;
  trigger: SyncTrigger;
  hint?: unknown;
}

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
  const payload: Record<string, unknown> = { sourceId: source.id, trigger };
  if (options.hint !== undefined) payload.hint = options.hint;
  return enqueue(SOURCE_SYNC_JOB, payload, {
    dedupeKey: sourceSyncDedupeKey(source.id),
    workspaceId: source.workspaceId,
    runAt: options.runAt,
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
    select: { id: true, type: true, workspaceId: true },
  });
  if (!source) return; // deleted since it was queued: nothing to do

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
    const sync = await loadConnectorSync(source.type);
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
      await finishSyncRun(run.id, { status, error: result.error ?? null });
      // Re-tag project documents and extract project memory once per workspace burst.
      await enqueue(PROJECTS_REFRESH_JOB, { workspaceId: source.workspaceId }, {
        dedupeKey: `${PROJECTS_REFRESH_JOB}:${source.workspaceId}`,
        workspaceId: source.workspaceId,
        maxAttempts: 2,
      }).catch(err => console.error("[Jobs] Could not queue project refresh:", err instanceof Error ? err.message : err));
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

export async function handleProjectsRefresh(payload: { workspaceId?: string }): Promise<void> {
  if (!payload?.workspaceId) throw new PermanentJobError("projects.refresh payload needs a workspaceId");
  const { refreshWorkspaceProjects } = await import("@/lib/project-matching");
  await refreshWorkspaceProjects(payload.workspaceId);
  const { extractWorkspaceProjectMemory } = await import("@/lib/project-memory");
  await extractWorkspaceProjectMemory(payload.workspaceId);
}

export { isSyncableSourceType };
