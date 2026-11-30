/**
 * Sync state shared by the Slack and Notion connectors (Wave 2, B2).
 *
 * Source.syncCursor holds the provider cursor plus a `pending` inbox of targeted work that webhooks
 * add (a Slack thread that got a reply, a Notion page that was edited). Webhooks APPEND to the inbox
 * with one atomic UPDATE; the connector DRAINS it at the start of a run (SELECT … FOR UPDATE, then
 * removes the key) and puts it back if the run fails. Connectors only ever patch their own top-level
 * keys (`||` merge), so an inbox item added while a run is in flight is never overwritten.
 *
 *   syncCursor = { pending: [{ k: "thread", c: "C1", ts: "…" }], channels: {…}, lastFullAt: "…" }
 *
 * Also here: the run time budget (so a long backfill stops cleanly and continues in a follow-up job
 * instead of being killed by the host), and read helpers on documents that the connectors need for
 * per-channel sweeps and for re-using already indexed content.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

/** One unit of targeted work. `k` is the kind; the other keys depend on it. */
export type PendingItem = { k: string } & Record<string, string | number | boolean | null | undefined>;

/** Inbox size cap. Beyond it the inbox collapses to one "overflow" item (= run a normal incremental sync). */
export const MAX_PENDING_ITEMS = 500;

function cleanItems(items: PendingItem[]): PendingItem[] {
  return items
    .filter(i => i && typeof i.k === "string" && i.k.length > 0)
    .map(i => Object.fromEntries(Object.entries(i).filter(([, v]) => v !== undefined)) as PendingItem);
}

/** Add work to the inbox of each source (idempotent for an item that is already queued). */
export async function appendPending(sourceIds: string[], items: PendingItem[]): Promise<void> {
  const clean = cleanItems(items);
  if (sourceIds.length === 0 || clean.length === 0) return;
  const json = JSON.stringify(clean);
  await prisma.$executeRaw`
    UPDATE sources
       SET sync_cursor = (CASE WHEN jsonb_typeof(sync_cursor) = 'object' THEN sync_cursor ELSE '{}'::jsonb END)
         || jsonb_build_object('pending',
              CASE
                WHEN jsonb_typeof(sync_cursor->'pending') <> 'array' OR sync_cursor->'pending' IS NULL
                  THEN ${json}::jsonb
                WHEN jsonb_array_length(sync_cursor->'pending') >= ${MAX_PENDING_ITEMS}
                  THEN '[{"k":"overflow"}]'::jsonb
                WHEN sync_cursor->'pending' @> ${json}::jsonb
                  THEN sync_cursor->'pending'
                ELSE sync_cursor->'pending' || ${json}::jsonb
              END)
     WHERE id = ANY(${sourceIds}::uuid[])`;
}

/** Take (and remove) everything in a source's inbox. */
export async function drainPending(sourceId: string): Promise<PendingItem[]> {
  const rows = await prisma.$queryRaw<Array<{ pending: unknown }>>`
    WITH old AS (
      SELECT id, sync_cursor->'pending' AS p FROM sources WHERE id = ${sourceId}::uuid FOR UPDATE
    )
    UPDATE sources s
       SET sync_cursor = s.sync_cursor - 'pending'
      FROM old
     WHERE s.id = old.id
    RETURNING old.p AS pending`;
  const pending = rows[0]?.pending;
  return Array.isArray(pending) ? cleanItems(pending as PendingItem[]) : [];
}

/** Items a job payload carried directly (`hint.pending`), for callers that enqueue with a hint. */
export function pendingFromHint(hint: unknown): PendingItem[] {
  const list = (hint as { pending?: unknown } | null | undefined)?.pending;
  return Array.isArray(list) ? cleanItems(list as PendingItem[]) : [];
}

export async function readCursor<T extends object>(sourceId: string): Promise<Partial<T>> {
  const row = await prisma.source.findUnique({ where: { id: sourceId }, select: { syncCursor: true } });
  const value = row?.syncCursor;
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Partial<T>) : {};
}

/** Merge top-level keys into Source.syncCursor (never touches `pending`). A null value clears a key. */
export async function patchCursor(sourceId: string, patch: Record<string, unknown>): Promise<void> {
  const rest = Object.fromEntries(Object.entries(patch).filter(([key]) => key !== "pending"));
  if (Object.keys(rest).length === 0) return;
  await prisma.$executeRaw`
    UPDATE sources
       SET sync_cursor = (CASE WHEN jsonb_typeof(sync_cursor) = 'object' THEN sync_cursor ELSE '{}'::jsonb END)
         || ${JSON.stringify(rest)}::jsonb
     WHERE id = ${sourceId}::uuid`;
}

/** Set (or with null, remove) one entry of a map-valued cursor key, e.g. channels[C123]. */
export async function patchCursorEntry(sourceId: string, key: string, entry: string, value: unknown): Promise<void> {
  if (key === "pending") throw new Error("pending is managed by appendPending/drainPending");
  const json = JSON.stringify(value ?? null);
  await prisma.$executeRaw`
    UPDATE sources
       SET sync_cursor = (CASE WHEN jsonb_typeof(sync_cursor) = 'object' THEN sync_cursor ELSE '{}'::jsonb END)
         || jsonb_build_object(${key}::text,
              CASE WHEN ${json}::jsonb = 'null'::jsonb
                THEN (CASE WHEN jsonb_typeof(sync_cursor->${key}::text) = 'object' THEN sync_cursor->${key}::text ELSE '{}'::jsonb END) - ${entry}::text
                ELSE (CASE WHEN jsonb_typeof(sync_cursor->${key}::text) = 'object' THEN sync_cursor->${key}::text ELSE '{}'::jsonb END)
                       || jsonb_build_object(${entry}::text, ${json}::jsonb)
              END)
     WHERE id = ${sourceId}::uuid`;
}

// ── Time budget ──────────────────────────────────────────────────────────────

/**
 * Default wall-clock budget for one connector run. The cron route and the sync route allow 300 s
 * (Vercel maxDuration); stopping at ~200 s leaves room to save the cursor and finish the SyncRun.
 * Override with CONNECTOR_SYNC_BUDGET_MS (e.g. higher on the long-running worker).
 */
export const DEFAULT_SYNC_BUDGET_MS = 200_000;

export class SyncBudget {
  readonly deadline: number;
  private stoppedFlag = false;
  constructor(ms = Number(process.env.CONNECTOR_SYNC_BUDGET_MS) || DEFAULT_SYNC_BUDGET_MS, private readonly now: () => number = Date.now) {
    this.deadline = now() + ms;
  }
  exceeded(): boolean {
    if (this.now() >= this.deadline) this.stoppedFlag = true;
    return this.stoppedFlag;
  }
  /** True once exceeded() has returned true: the run stopped early and should continue in a follow-up. */
  get stopped(): boolean {
    return this.stoppedFlag;
  }
}

// ── Read helpers on documents ────────────────────────────────────────────────

/** When the sync run started: the `lastSeenAt` every document touched by the run gets. */
export async function runStartedAt(runId: string): Promise<Date> {
  const run = await prisma.syncRun.findUnique({ where: { id: runId }, select: { startedAt: true } });
  if (!run) throw new Error(`Sync run ${runId} not found`);
  return run.startedAt;
}

export interface ReusableDocument {
  title: string;
  content: string;
  sourceUpdatedAt: Date | null;
  indexedAt: Date | null;
}

/**
 * An already indexed document's stored text, so a connector can re-upsert it unchanged (which only
 * marks it seen and refreshes access) instead of downloading and parsing it again.
 */
export async function reusableDocument(sourceId: string, externalId: string): Promise<ReusableDocument | null> {
  const doc = await prisma.document.findUnique({
    where: { sourceId_externalId: { sourceId, externalId } },
    select: { title: true, rawContent: true, indexStatus: true, sourceUpdatedAt: true, indexedAt: true, contentHash: true },
  });
  if (!doc || doc.indexStatus !== "indexed" || !doc.contentHash || doc.rawContent == null) return null;
  return { title: doc.title, content: doc.rawContent, sourceUpdatedAt: doc.sourceUpdatedAt, indexedAt: doc.indexedAt };
}

/** External ids of a source's documents, optionally only those starting with `prefix` and/or not seen since `seenBefore`. */
export async function documentExternalIds(
  sourceId: string,
  options: { prefix?: string; seenBefore?: Date; suffix?: string } = {}
): Promise<string[]> {
  const where: Prisma.DocumentWhereInput = { sourceId };
  if (options.prefix || options.suffix) {
    where.externalId = {
      ...(options.prefix ? { startsWith: options.prefix } : {}),
      ...(options.suffix ? { endsWith: options.suffix } : {}),
    };
  }
  if (options.seenBefore) where.OR = [{ lastSeenAt: null }, { lastSeenAt: { lt: options.seenBefore } }];
  const rows = await prisma.document.findMany({ where, select: { externalId: true } });
  return rows.map(r => r.externalId);
}

/** Document ids for external ids (to apply access without re-indexing). */
export async function documentIdsFor(sourceId: string, prefix: string): Promise<string[]> {
  const rows = await prisma.document.findMany({
    where: { sourceId, externalId: { startsWith: prefix } },
    select: { id: true },
  });
  return rows.map(r => r.id);
}

/** Short, single-line error text for logs and run messages (never includes tokens: callers pass messages only). */
export function errorMessage(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/\s+/g, " ").slice(0, 300);
}
