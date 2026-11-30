import { prisma } from "./db";
import { CLASSIFIER_MODEL } from "./memory/llm";
import { extractMemoriesForDocuments } from "./memory/extract";
import { MEMORY_TYPES as ALL_MEMORY_TYPES, type MemoryType as AnyMemoryType } from "./memory/types";

/**
 * Project memory: the decisions, risks, milestones, questions, facts and commitments found in a
 * project's documents. Since AI-09 there is ONE extractor for the whole workspace
 * (lib/memory/extract.ts); a memory extracted from a document that belongs to a project carries that
 * project's id. This file keeps the project-facing entry points:
 *
 *  - extractProjectMemory: the "Update memory" button on a project — reads the project's confirmed
 *    documents that changed since they were last read (document_projects.extracted_hash).
 *  - extractWorkspaceProjectMemory: backlog sweep for the `projects.refresh` job. Documents from the
 *    sync that just finished are handled by the source.synced handler, so this only picks up
 *    documents older than BACKLOG_AFTER_MS that are still unread (e.g. after a budget pause).
 */
export const EXTRACTION_MODEL = CLASSIFIER_MODEL;
export const MEMORY_TYPES = ALL_MEMORY_TYPES;
export type MemoryType = AnyMemoryType;

const BACKLOG_AFTER_MS = 30 * 60 * 1000;

export type ExtractResult = { processed: number; created: number; remaining: number; failed: number; stoppedReason?: string | null };

async function pendingDocuments(projectId: string, olderThan?: Date): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ document_id: string }>>`
    SELECT dp.document_id
    FROM document_projects dp
    JOIN documents d ON d.id = dp.document_id
    WHERE dp.project_id = ${projectId}::uuid
      AND dp.status = 'confirmed'
      AND d.raw_content IS NOT NULL
      AND (dp.extracted_hash IS DISTINCT FROM COALESCE(d.content_hash, md5(d.raw_content)))
      AND (${olderThan ?? null}::timestamp IS NULL OR d.updated_at < ${olderThan ?? null}::timestamp)
    ORDER BY d.updated_at DESC`;
  return rows.map(r => r.document_id);
}

/** Reads up to `limit` new or changed documents of one project. */
export async function extractProjectMemory(projectId: string, limit = 6): Promise<ExtractResult> {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } });
  if (!project) return { processed: 0, created: 0, remaining: 0, failed: 0 };
  const pending = await pendingDocuments(projectId);
  const batch = pending.slice(0, limit);
  const stats = await extractMemoriesForDocuments(project.workspaceId, batch, { limit });
  return {
    processed: stats.processed,
    created: stats.created,
    remaining: Math.max(0, pending.length - stats.processed),
    failed: stats.failed,
    stoppedReason: stats.stoppedReason === "limit" ? null : stats.stoppedReason,
  };
}

/** Backlog sweep after a sync: a few older unread documents per active project. */
export async function extractWorkspaceProjectMemory(workspaceId: string, perProject = 10) {
  const projects = await prisma.project.findMany({
    where: { workspaceId, status: { in: ["active", "planning", "on_hold"] } },
    select: { id: true },
  });
  const olderThan = new Date(Date.now() - BACKLOG_AFTER_MS);
  for (const p of projects) {
    try {
      const pending = (await pendingDocuments(p.id, olderThan)).slice(0, perProject);
      if (pending.length) await extractMemoriesForDocuments(workspaceId, pending, { limit: perProject });
    } catch (err) {
      console.error(`[Projects] Memory extraction failed for project ${p.id}:`, err instanceof Error ? err.message : "error");
    }
  }
}
