/**
 * Hinted syncs for webhook-driven connectors (GitHub, Linear).
 *
 * A webhook queues a `source.sync` (trigger "webhook") with a hint naming what changed, so the
 * connector refreshes those items first instead of re-listing everything. Syncs are deduped per
 * source: when a sync is already queued, its payload gets the new hint merged in (so two quick
 * events for different issues both reach the run). When a sync is already running, the hint is
 * dropped; the connector's incremental cursors still pick the change up on the next run.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import type { SyncTrigger } from "@/modules/sources/pipeline";

/** Bursts of webhook events collapse into one sync this long after the first. */
export const WEBHOOK_DEBOUNCE_MS = 30_000;

export interface HintedEnqueueResult {
  jobId: string;
  deduped: boolean;
  /** The hint was merged into an already queued job. */
  merged: boolean;
}

export async function enqueueHintedSync<H>(
  source: { id: string; workspaceId: string },
  hint: H,
  merge: (current: unknown, next: H) => H,
  options: { trigger?: SyncTrigger; delayMs?: number } = {}
): Promise<HintedEnqueueResult> {
  const runAt = new Date(Date.now() + (options.delayMs ?? WEBHOOK_DEBOUNCE_MS));
  const job = await enqueueSourceSync(source, options.trigger ?? "webhook", { runAt, hint });
  if (!job.deduped || job.status !== "queued") return { jobId: job.id, deduped: job.deduped, merged: false };

  const payload = (job.payload ?? {}) as Record<string, unknown>;
  const mergedHint = merge(payload.hint, hint);
  // Only while it is still queued: a claimed job already read its payload.
  const updated = await prisma.job.updateMany({
    where: { id: job.id, status: "queued" },
    data: { payload: { ...payload, hint: mergedHint } as Prisma.InputJsonValue },
  });
  return { jobId: job.id, deduped: true, merged: updated.count === 1 };
}

/** Union of two string/number lists, capped so a flood of events cannot grow a payload forever. */
export function unionList<T extends string | number>(a: unknown, b: T[] | undefined, cap = 500): T[] {
  const out = new Set<T>(Array.isArray(a) ? (a as T[]) : []);
  for (const v of b ?? []) out.add(v);
  return [...out].slice(0, cap);
}
