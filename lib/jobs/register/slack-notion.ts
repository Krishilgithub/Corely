/**
 * Job handlers owned by B2 (Slack + Notion). Called once from lib/jobs/handlers.ts.
 *
 * `slack-notion.followup-sync` makes sure a source syncs again AFTER the sync that is running now.
 * enqueueSourceSync dedupes on the source (one queued-or-running sync at a time), so a webhook that
 * arrives while a sync runs, or a backfill that stopped at its time budget, cannot queue another
 * `source.sync` directly. The follow-up job waits (RescheduleJobError, no attempt spent) until the
 * running sync is done, then queues the next one. The work itself is in Source.syncCursor.pending,
 * so nothing is lost while it waits.
 */
import { prisma } from "@/lib/db";
import { registerJobHandler } from "../registry";
import { enqueue, PermanentJobError, RescheduleJobError, type EnqueuedJob } from "../queue";
import { enqueueSourceSync } from "../source-sync";
import type { SyncTrigger } from "@/modules/sources/pipeline";
import { appendPending, type PendingItem } from "@/modules/sources/connectors/slack-notion-state";

export const FOLLOWUP_SYNC_JOB = "slack-notion.followup-sync";
const FOLLOWUP_WAIT_MS = 30_000;

export interface FollowupSyncPayload {
  sourceId: string;
  trigger: SyncTrigger;
}

type SourceRef = { id: string; workspaceId: string };

export function register(): void {
  registerJobHandler<FollowupSyncPayload>(FOLLOWUP_SYNC_JOB, handleFollowupSync);
}

export async function handleFollowupSync(payload: FollowupSyncPayload): Promise<void> {
  if (!payload?.sourceId) throw new PermanentJobError(`${FOLLOWUP_SYNC_JOB} payload needs a sourceId`);
  const source = await prisma.source.findUnique({ where: { id: payload.sourceId }, select: { id: true, workspaceId: true } });
  if (!source) return;
  const job = await enqueueSourceSync(source, payload.trigger ?? "webhook");
  if (job.deduped && job.status === "running") {
    throw new RescheduleJobError(FOLLOWUP_WAIT_MS, "Waiting for the running sync to finish");
  }
}

/** Queue one more sync of `source` that starts after the current one (deduped per source). */
export async function enqueueFollowupSync(source: SourceRef, trigger: SyncTrigger, delayMs = FOLLOWUP_WAIT_MS): Promise<EnqueuedJob> {
  return enqueue(FOLLOWUP_SYNC_JOB, { sourceId: source.id, trigger }, {
    dedupeKey: `${FOLLOWUP_SYNC_JOB}:${source.id}`,
    workspaceId: source.workspaceId,
    runAt: new Date(Date.now() + delayMs),
    maxAttempts: 3,
  });
}

/**
 * Webhook entry point: record `items` in the source's pending inbox and queue a debounced
 * `source.sync` (trigger "webhook"). If a sync is already running, a follow-up is queued too.
 */
export async function queueHintedSync(
  source: SourceRef,
  items: PendingItem[],
  options: { debounceMs: number; hint?: Record<string, unknown> }
): Promise<{ job: EnqueuedJob; followup: boolean }> {
  await appendPending([source.id], items);
  const job = await enqueueSourceSync(source, "webhook", {
    runAt: new Date(Date.now() + options.debounceMs),
    hint: options.hint,
  });
  let followup = false;
  if (job.deduped && job.status === "running") {
    await enqueueFollowupSync(source, "webhook", Math.max(options.debounceMs, 5_000));
    followup = true;
  }
  return { job, followup };
}
