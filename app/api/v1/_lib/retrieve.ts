/**
 * Retrieval for the public API: hybrid search limited to what an API key may read
 * (sources visible to everyone, never restricted documents). See lib/api-auth.ts.
 */
import { prisma } from "@/lib/db";
import { hybridSearch, type RetrievedChunk } from "@/lib/retrieval";
import { apiKeyAccess, apiKeySourceIds } from "@/lib/api-auth";

export interface ApiRetrieveOptions {
  workspaceId: string;
  query: string;
  /** Optional narrowing; ids the key cannot read are ignored. */
  sourceIds?: string[];
  limit: number;
  maxPerDocument?: number;
  rerank?: { workspaceId: string; userId?: string | null } | null;
}

/** Source ids the key may read, narrowed by `requested` (never widened). */
export async function apiScopedSourceIds(workspaceId: string, requested?: string[]): Promise<string[]> {
  const visible = await apiKeySourceIds(workspaceId);
  if (!requested || requested.length === 0) return visible;
  const wanted = new Set(requested);
  return visible.filter((id) => wanted.has(id));
}

export async function apiRetrieve(opts: ApiRetrieveOptions): Promise<RetrievedChunk[]> {
  const sourceIds = await apiScopedSourceIds(opts.workspaceId, opts.sourceIds);
  if (sourceIds.length === 0) return [];
  const { chunks } = await hybridSearch({
    workspaceId: opts.workspaceId,
    query: opts.query,
    sourceIds,
    access: apiKeyAccess(opts.workspaceId),
    limit: opts.limit * 2,
    candidates: 40,
    maxPerDocument: opts.maxPerDocument,
    rerank: opts.rerank ?? null,
  });
  if (chunks.length === 0) return [];
  // Belt and braces: drop every restricted document (even ones opened to the whole workspace).
  const docIds = [...new Set(chunks.map((c) => c.documentId))];
  const restricted = await prisma.document.findMany({
    where: { id: { in: docIds }, workspaceId: opts.workspaceId, aclMode: "restricted" },
    select: { id: true },
  });
  const blocked = new Set(restricted.map((d) => d.id));
  const allowedSources = new Set(sourceIds);
  return chunks.filter((c) => !blocked.has(c.documentId) && allowedSources.has(c.sourceId)).slice(0, opts.limit);
}

/** Only real web links leave the API. */
export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function snippetOf(text: string, max = 240): string {
  const flat = text.replace(/^\[[^\]\n]*\]\n/, "").replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}
