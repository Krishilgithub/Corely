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
 */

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
}

export interface UpsertDocumentResult {
  documentId: string;
  status: "added" | "updated" | "unchanged" | "failed";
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

function notImplemented(name: string): never {
  throw new Error(`modules/sources/pipeline.${name} is not implemented yet (Wave 1, agent A3).`);
}

export async function startSyncRun(_input: { sourceId: string; trigger: SyncTrigger }): Promise<SyncRunHandle> {
  return notImplemented("startSyncRun");
}

export async function upsertDocument(_input: UpsertDocumentInput): Promise<UpsertDocumentResult> {
  return notImplemented("upsertDocument");
}

/** Delete specific documents (and their chunks) by external id, e.g. from a change feed. */
export async function deleteDocuments(_input: { runId?: string; sourceId: string; externalIds: string[] }): Promise<number> {
  return notImplemented("deleteDocuments");
}

/** Delete this source's documents not seen in the given (full) run. Returns how many were removed. */
export async function purgeUnseen(_input: { runId: string; sourceId: string }): Promise<number> {
  return notImplemented("purgeUnseen");
}

export async function finishSyncRun(_runId: string, _input: FinishSyncRunInput): Promise<void> {
  return notImplemented("finishSyncRun");
}

/** Delete one document by id (UI/API delete). */
export async function deleteDocumentById(_documentId: string): Promise<void> {
  return notImplemented("deleteDocumentById");
}
