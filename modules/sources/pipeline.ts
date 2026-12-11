/**
 * Shared ingestion pipeline: the ONE way any connector, upload or API route stores content.
 *
 *   const run = await startSyncRun({ sourceId, trigger: "schedule" });
 *   for (const item of providerItems) {
 *     await upsertDocument({ runId: run.id, sourceId, externalId, title, url, content, sourceUpdatedAt });
 *   }
 *   await purgeUnseen({ runId: run.id, sourceId });          // only after a FULL listing
 *   await finishSyncRun(run.id, { status: "succeeded" });
 *
 * Contract (Wave 1, agent A3 implements; signatures are fixed — other agents already call them):
 * - upsertDocument skips unchanged content (sha256 hash), otherwise chunks (modules/ai/chunker),
 *   embeds in batches with retry (lib/embeddings), and replaces the document's chunks in ONE
 *   transaction, writing via Prisma (not supabase-js) so it works against any DATABASE_URL.
 *   If embedding fails, the document is saved with indexStatus "failed" and its content hash is
 *   NOT advanced, so the next sync retries it (CON-07).
 * - Every document touched in a run gets lastSeenAt = run start. purgeUnseen deletes documents of
 *   the source whose lastSeenAt is older than the run start (CON-06). Call it only when the run
 *   listed everything (not for incremental/webhook runs, which use deleteDocuments instead).
 * - Stats are accumulated on the SyncRun row; finishSyncRun also updates Source.status,
 *   errorMessage, itemsIndexed, lastSyncedAt and nextSyncAt.
 *
 * Inside the job queue (lib/jobs), the `source.sync` handler owns the run: it calls startSyncRun,
 * passes `{ runId }` to the connector, and calls finishSyncRun (also on failure, CON-12).
 */

import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { chunkText } from "@/modules/ai/chunker";
import { generateEmbeddings, EMBEDDING_MODEL, toVectorLiteral } from "@/lib/embeddings";
import { emitEvent } from "@/lib/events";
import { exclusionReason } from "@/lib/connector-policy";
import { sourceExcludeRules } from "@/lib/connector-policy-server";
import { isDemoSourceConfig } from "@/lib/demo/flags";

export type SyncTrigger = "manual" | "schedule" | "webhook" | "connect" | "upload" | "api";

export interface ChunkInput {
  content: string;
  /** Per-chunk time, e.g. a Slack message's own timestamp (AI-13). */
  sourceUpdatedAt?: Date | null;
  metadata?: Record<string, unknown>;
}

export interface UpsertDocumentInput {
  /** SyncRun id from startSyncRun; omit for one-off writes (uploads, API). */
  runId?: string;
  sourceId: string;
  /** Stable id in the source tool (file id, page id, thread id…). Unique per source. */
  externalId: string;
  title: string;
  url?: string | null;
  fileType?: string | null;
  /** Full plain text. Ignored when `chunks` is given (pre-chunked content, e.g. per Slack message). */
  content: string;
  chunks?: ChunkInput[];
  /** Last modified time in the source tool (CON-13). */
  sourceUpdatedAt?: Date | null;
  metadata?: Record<string, unknown>;
  /**
   * Who may see this document in the source tool (CON-02). Omit to leave the stored access as is.
   * Applied on every upsert, even when the content is unchanged (sharing can change on its own).
   */
  access?: DocumentAccessInput;
}

/** A principal allowed to see a document in the source tool. Emails and domains are lower-cased. */
export interface AccessPrincipal {
  type: "email" | "domain" | "external_user" | "external_group" | "anyone_in_workspace";
  /** Email, domain, provider user/group id, or "*" for anyone_in_workspace. */
  id: string;
  /** Provider for external_user / external_group ids, e.g. "slack", "github", "google". */
  provider?: string;
}

export interface DocumentAccessInput {
  /**
   * source: follow the source's visibility (default, e.g. a public Slack channel or a workspace-wide wiki).
   * restricted: only the listed principals (and the source owner) may see it.
   * public: anyone who can see the source (e.g. "anyone with the link" in Drive).
   */
  mode: "source" | "restricted" | "public";
  principals?: AccessPrincipal[];
}

export interface UpsertDocumentResult {
  documentId: string;
  /** excluded: an exclusion rule left it out, so nothing was stored (documentId is "" unless an old copy was removed). */
  status: "added" | "updated" | "unchanged" | "failed" | "excluded";
  error?: string;
}

export interface SyncRunHandle {
  id: string;
  sourceId: string;
  workspaceId: string;
  startedAt: Date;
}

export interface FinishSyncRunInput {
  status: "succeeded" | "partial" | "failed";
  error?: string | null;
}

/** Longest error text stored on a document, run or source. */
const MAX_ERROR_CHARS = 500;
/** Chunk rows per INSERT statement. */
const INSERT_BATCH = 100;

export function truncateError(message: string | null | undefined): string | null {
  if (!message) return null;
  const oneLine = message.replace(/\s+/g, " ").trim();
  return oneLine.length > MAX_ERROR_CHARS ? `${oneLine.slice(0, MAX_ERROR_CHARS - 1)}…` : oneLine;
}

function errorText(err: unknown): string {
  return truncateError(err instanceof Error ? err.message : String(err)) ?? "Unknown error";
}

// ── Sync runs ────────────────────────────────────────────────────────────────

export async function startSyncRun(input: { sourceId: string; trigger: SyncTrigger }): Promise<SyncRunHandle> {
  const source = await prisma.source.findUnique({
    where: { id: input.sourceId },
    select: { id: true, workspaceId: true },
  });
  if (!source) throw new Error(`Source ${input.sourceId} not found`);

  const run = await prisma.syncRun.create({
    data: { workspaceId: source.workspaceId, sourceId: source.id, trigger: input.trigger, status: "running" },
    select: { id: true, sourceId: true, workspaceId: true, startedAt: true },
  });
  await prisma.source.update({
    where: { id: source.id },
    data: { status: "syncing", errorMessage: null },
  });
  return run;
}

type RunCounter = "itemsSeen" | "itemsAdded" | "itemsUpdated" | "itemsDeleted" | "itemsFailed";

async function bumpRun(runId: string | undefined, counts: Partial<Record<RunCounter, number>>) {
  if (!runId) return;
  const data: Prisma.SyncRunUpdateInput = {};
  for (const [key, value] of Object.entries(counts) as Array<[RunCounter, number]>) {
    if (value) data[key] = { increment: value };
  }
  if (Object.keys(data).length === 0) return;
  await prisma.syncRun.update({ where: { id: runId }, data });
}

/**
 * End a run and update the source: status ("synced" or "error"), errorMessage, itemsIndexed
 * (counted from the documents, so it never drifts), lastSyncedAt (successful runs only) and
 * nextSyncAt (now + the source's interval, also after a failure so the schedule keeps trying).
 */
export async function finishSyncRun(runId: string, input: FinishSyncRunInput): Promise<void> {
  const now = new Date();
  const run = await prisma.syncRun.update({
    where: { id: runId },
    data: { status: input.status, finishedAt: now, error: truncateError(input.error) },
    select: { sourceId: true, workspaceId: true, startedAt: true, itemsFailed: true, itemsAdded: true, itemsUpdated: true, itemsDeleted: true },
  });

  const source = await prisma.source.findUnique({
    where: { id: run.sourceId },
    select: { id: true, syncIntervalMinutes: true },
  });
  if (!source) return; // deleted mid-run

  const itemsIndexed = await prisma.document.count({
    where: { sourceId: source.id, indexStatus: { not: "failed" } },
  });
  const failed = input.status === "failed";
  const interval = Math.max(5, source.syncIntervalMinutes || 60);
  const errorMessage = failed
    ? truncateError(input.error) ?? "Sync failed"
    : input.status === "partial"
      ? truncateError(input.error) ??
        `${run.itemsFailed} item${run.itemsFailed === 1 ? "" : "s"} could not be indexed and will be retried on the next sync.`
      : null;

  await prisma.source.update({
    where: { id: source.id },
    data: {
      status: failed ? "error" : "synced",
      errorMessage,
      itemsIndexed,
      ...(failed ? {} : { lastSyncedAt: now }),
      nextSyncAt: new Date(now.getTime() + interval * 60_000),
    },
  });

  // Tell memory extraction, insights and workflows that this source changed (lib/events.ts).
  if (!failed && run.itemsAdded + run.itemsUpdated + run.itemsDeleted > 0) {
    await emitEvent(
      "source.synced",
      {
        sourceId: source.id,
        runId,
        startedAt: run.startedAt.toISOString(),
        status: input.status,
        added: run.itemsAdded,
        updated: run.itemsUpdated,
        deleted: run.itemsDeleted,
      },
      { workspaceId: run.workspaceId, dedupeKey: `source.synced:${runId}` }
    );
  }
}

// ── Documents ────────────────────────────────────────────────────────────────

type Db = Prisma.TransactionClient | typeof prisma;

function normalizePrincipal(p: AccessPrincipal): { principalType: string; principalId: string; provider: string } {
  const lower = p.type === "email" || p.type === "domain";
  return {
    principalType: p.type,
    principalId: lower ? p.id.trim().toLowerCase() : p.id.trim(),
    provider: p.provider ?? "",
  };
}

/** Replace a document's mirrored access list. No-op when `access` is undefined. */
export async function applyDocumentAccess(db: Db, documentId: string, access: DocumentAccessInput | undefined): Promise<void> {
  if (!access) return;
  const rows = new Map<string, { principalType: string; principalId: string; provider: string }>();
  for (const p of access.mode === "restricted" ? access.principals ?? [] : []) {
    if (!p.id?.trim()) continue;
    const row = normalizePrincipal(p);
    rows.set(`${row.principalType}\u0000${row.principalId}`, row);
  }
  await db.document.update({ where: { id: documentId }, data: { aclMode: access.mode } });
  await db.documentAccess.deleteMany({ where: { documentId } });
  if (rows.size > 0) {
    await db.documentAccess.createMany({
      data: [...rows.values()].map(r => ({ documentId, ...r })),
      skipDuplicates: true,
    });
  }
}

const runStartCache = new Map<string, Date>();

async function runStart(runId: string): Promise<Date> {
  const cached = runStartCache.get(runId);
  if (cached) return cached;
  const run = await prisma.syncRun.findUnique({ where: { id: runId }, select: { startedAt: true } });
  if (!run) throw new Error(`Sync run ${runId} not found`);
  if (runStartCache.size > 500) runStartCache.clear();
  runStartCache.set(runId, run.startedAt);
  return run.startedAt;
}

interface PreparedChunk {
  content: string;
  tokenCount: number;
  sourceUpdatedAt: Date | null;
  metadata: Record<string, unknown>;
}

function prepareChunks(input: UpsertDocumentInput): PreparedChunk[] {
  const base = input.metadata ?? {};
  if (input.chunks) {
    return input.chunks
      .map(c => ({ ...c, content: c.content.trim() }))
      .filter(c => c.content.length > 0)
      .map(c => ({
        content: c.content,
        tokenCount: c.content.split(/\s+/).filter(Boolean).length,
        sourceUpdatedAt: c.sourceUpdatedAt ?? input.sourceUpdatedAt ?? null,
        metadata: { ...base, ...(c.metadata ?? {}) },
      }));
  }
  return chunkText(input.content, input.title).map(c => ({
    content: c.content,
    tokenCount: c.tokenCount,
    sourceUpdatedAt: input.sourceUpdatedAt ?? null,
    // Chunker metadata (e.g. headings) on top of the document's metadata.
    metadata: { ...base, ...((c.metadata as Record<string, unknown> | undefined) ?? {}) },
  }));
}

/** Hash of everything that ends up in the chunks: title (prefixed to chunks) and content. */
export function contentHashOf(input: Pick<UpsertDocumentInput, "title" | "content" | "chunks">): string {
  const body = input.chunks
    ? input.chunks.map(c => `${c.content}\u0000${c.sourceUpdatedAt?.toISOString() ?? ""}`).join("\u0001")
    : input.content;
  return createHash("sha256").update(`${input.title}\u0002${body}`).digest("hex");
}

function toJson(value: Record<string, unknown> | undefined): Prisma.InputJsonValue {
  return (value ?? {}) as Prisma.InputJsonValue;
}

/** `timestamp without time zone` columns hold UTC; cast an ISO string so the session time zone never shifts it. */
function sqlTimestamp(date: Date | null): Prisma.Sql {
  return date ? Prisma.sql`${date.toISOString()}::timestamp(3)` : Prisma.sql`NULL`;
}

function vectorOrNull(vector: number[] | null | undefined): string | null {
  return vector ? toVectorLiteral(vector) : null;
}

export async function upsertDocument(input: UpsertDocumentInput): Promise<UpsertDocumentResult> {
  const source = await prisma.source.findUnique({
    where: { id: input.sourceId },
    select: { id: true, workspaceId: true, type: true, config: true, workspace: { select: { settings: true } } },
  });
  if (!source) throw new Error(`Source ${input.sourceId} not found`);

  const where = { sourceId_externalId: { sourceId: source.id, externalId: input.externalId } };

  // Exclusion rules (the admin's for this connector plus the source's own, lib/connector-policy.ts).
  // An excluded item is never stored; a copy indexed before the rule existed is removed now.
  const excludedBecause = exclusionReason(input, sourceExcludeRules(source.workspace.settings, source.type, source.config));
  if (excludedBecause) {
    const stale = await prisma.document.findUnique({ where, select: { id: true } });
    if (stale) await prisma.document.deleteMany({ where: { id: stale.id } });
    await bumpRun(input.runId, { itemsSeen: 1, itemsDeleted: stale ? 1 : 0 });
    return { documentId: stale?.id ?? "", status: "excluded", error: `Left out: it ${excludedBecause}` };
  }

  const seenAt = input.runId ? await runStart(input.runId) : new Date();
  const hash = contentHashOf(input);
  const existing = await prisma.document.findUnique({
    where,
    select: { id: true, contentHash: true, indexStatus: true },
  });

  const descriptive = {
    title: input.title,
    url: input.url ?? null,
    fileType: input.fileType ?? null,
    metadata: toJson(input.metadata),
    sourceUpdatedAt: input.sourceUpdatedAt ?? null,
    lastSeenAt: seenAt,
  };

  // Unchanged and fully indexed: only record that this run saw it (and refresh cheap fields).
  if (existing && existing.contentHash === hash && existing.indexStatus === "indexed") {
    await prisma.$transaction(async tx => {
      await tx.document.update({ where: { id: existing.id }, data: descriptive });
      await applyDocumentAccess(tx, existing.id, input.access);
    });
    await bumpRun(input.runId, { itemsSeen: 1 });
    return { documentId: existing.id, status: "unchanged" };
  }

  const rawContent = input.chunks && !input.content ? input.chunks.map(c => c.content).join("\n\n") : input.content;
  const chunks = prepareChunks(input);

  let vectors: Array<number[] | null>;
  try {
    vectors = await generateEmbeddings(
      chunks.map(c => c.content),
      { workspaceId: source.workspaceId }
    );
  } catch (err) {
    // Demo sources (lib/demo) must work on a stage without an embeddings key: store the chunks
    // without vectors. Retrieval still finds them by full-text search.
    if (isDemoSourceConfig(source.config)) {
      vectors = chunks.map(() => null);
    } else {
      const message = errorText(err);
      // Keep the old hash and chunks (still searchable, just stale); mark failed so the next run retries.
      const doc = await prisma.document.upsert({
        where,
        create: {
          workspaceId: source.workspaceId,
          sourceId: source.id,
          externalId: input.externalId,
          rawContent,
          contentHash: null,
          indexStatus: "failed",
          indexError: message,
          ...descriptive,
        },
        update: { ...descriptive, indexStatus: "failed", indexError: message },
        select: { id: true },
      });
      await applyDocumentAccess(prisma, doc.id, input.access);
      await bumpRun(input.runId, { itemsSeen: 1, itemsFailed: 1 });
      return { documentId: doc.id, status: "failed", error: message };
    }
  }

  const documentId = await prisma.$transaction(
    async tx => {
      const doc = await tx.document.upsert({
        where,
        create: {
          workspaceId: source.workspaceId,
          sourceId: source.id,
          externalId: input.externalId,
          rawContent,
          contentHash: hash,
          indexStatus: "indexed",
          indexError: null,
          indexedAt: new Date(),
          ...descriptive,
        },
        update: {
          ...descriptive,
          rawContent,
          contentHash: hash,
          indexStatus: "indexed",
          indexError: null,
          indexedAt: new Date(),
        },
        select: { id: true },
      });

      await tx.documentChunk.deleteMany({ where: { documentId: doc.id } });

      for (let start = 0; start < chunks.length; start += INSERT_BATCH) {
        const rows = chunks.slice(start, start + INSERT_BATCH).map((chunk, i) => {
          const index = start + i;
          return Prisma.sql`(
            ${source.workspaceId}::uuid, ${doc.id}::uuid, ${source.id}::uuid, ${chunk.content}, ${index},
            ${chunk.tokenCount}, ${JSON.stringify(chunk.metadata)}::jsonb, ${vectorOrNull(vectors[index])}::vector,
            ${sqlTimestamp(chunk.sourceUpdatedAt)}, ${vectors[index] ? EMBEDDING_MODEL : null}
          )`;
        });
        await tx.$executeRaw`
          INSERT INTO document_chunks
            (workspace_id, document_id, source_id, content, chunk_index, token_count, metadata, embedding, source_updated_at, embedding_model)
          VALUES ${Prisma.join(rows)}`;
      }
      await applyDocumentAccess(tx, doc.id, input.access);
      return doc.id;
    },
    { timeout: 60_000, maxWait: 15_000 }
  );

  const status = existing ? "updated" : "added";
  await bumpRun(input.runId, { itemsSeen: 1, [status === "added" ? "itemsAdded" : "itemsUpdated"]: 1 });
  return { documentId, status };
}

/** Delete specific documents (and their chunks) by external id, e.g. from a change feed. */
export async function deleteDocuments(input: { runId?: string; sourceId: string; externalIds: string[] }): Promise<number> {
  if (input.externalIds.length === 0) return 0;
  const { count } = await prisma.document.deleteMany({
    where: { sourceId: input.sourceId, externalId: { in: input.externalIds } },
  });
  await bumpRun(input.runId, { itemsDeleted: count });
  return count;
}

/** Delete this source's documents not seen in the given (full) run. Returns how many were removed. */
export async function purgeUnseen(input: { runId: string; sourceId: string }): Promise<number> {
  const run = await prisma.syncRun.findUnique({
    where: { id: input.runId },
    select: { sourceId: true, startedAt: true, status: true },
  });
  if (!run || run.sourceId !== input.sourceId) throw new Error(`Sync run ${input.runId} does not belong to source ${input.sourceId}`);
  if (run.status !== "running") throw new Error(`Sync run ${input.runId} is ${run.status}; purge only during a running full sync`);

  const { count } = await prisma.document.deleteMany({
    where: {
      sourceId: input.sourceId,
      OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: run.startedAt } }],
    },
  });
  await bumpRun(input.runId, { itemsDeleted: count });
  return count;
}

/** Delete one document by id (UI/API delete). The caller checks the workspace first. */
export async function deleteDocumentById(documentId: string): Promise<void> {
  const doc = await prisma.document.findUnique({ where: { id: documentId }, select: { sourceId: true } });
  if (!doc) return;
  await prisma.document.deleteMany({ where: { id: documentId } });
  const itemsIndexed = await prisma.document.count({
    where: { sourceId: doc.sourceId, indexStatus: { not: "failed" } },
  });
  await prisma.source.update({ where: { id: doc.sourceId }, data: { itemsIndexed } });
}
