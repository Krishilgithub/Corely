/**
 * Memory retrieval for Ask (AI-09) and the Memory page.
 *
 *   const scope = await resolveRetrievalScope(user);           // lib/retrieval
 *   const memories = await searchMemories(scope, question, { projectId, embedding });
 *   const block = formatMemoriesForPrompt(memories, allowedHosts);
 *
 * Only memories the reader may see (./access.ts) and, by default, only ACTIVE ones: a superseded
 * decision is history, not an answer. Vector similarity when an embedding is available (the query
 * embedding Ask already computed can be passed in), keyword match otherwise. Results are labelled
 * by trust: written by a member vs extracted from a source document.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { generateEmbedding, isEmbeddingConfigured, toVectorLiteral } from "@/lib/embeddings";
import { wrapMemory, type MemoryTrust } from "@/lib/prompt-safety";
import { memoryAclSql, memoryReadWhere, type MemoryScope } from "./access";
import { memoryTopic, normalizeTitle } from "./types";

export interface MemoryHit {
  id: string;
  type: string;
  category: string;
  title: string;
  content: string;
  topic: string | null;
  status: string;
  occurredAt: Date;
  projectId: string | null;
  trust: MemoryTrust;
  sourceDocument: { id: string; title: string; url: string | null } | null;
  /** Cosine similarity, or null for a keyword match. */
  similarity: number | null;
}

export interface SearchMemoriesOptions {
  limit?: number;
  projectId?: string | null;
  /** Include superseded decisions (history views). */
  includeSuperseded?: boolean;
  /** Pre-computed query embedding (saves a call). */
  embedding?: number[] | null;
  /** Vector matches below this are dropped. */
  minSimilarity?: number;
  workspaceIdForUsage?: string;
}

const DEFAULT_MIN_SIMILARITY = 0.3;

interface Row {
  id: string;
  type: string | null;
  category: string;
  title: string;
  content: string;
  badges: unknown;
  topic: string | null;
  status: string;
  occurred_at: Date | null;
  created_at: Date;
  project_id: string | null;
  author_id: string | null;
  source_document_id: string | null;
  doc_title: string | null;
  doc_url: string | null;
  similarity: number | null;
}

function toHit(r: Row): MemoryHit {
  return {
    id: r.id,
    type: r.type ?? r.category,
    category: r.category,
    title: r.title,
    content: r.content,
    topic: memoryTopic(r),
    status: r.status,
    occurredAt: r.occurred_at ?? r.created_at,
    projectId: r.project_id,
    trust: r.source_document_id && !r.author_id ? "extracted_from_source" : "member_recorded",
    sourceDocument: r.source_document_id ? { id: r.source_document_id, title: r.doc_title ?? "Document", url: r.doc_url } : null,
    similarity: r.similarity === null ? null : Number(r.similarity),
  };
}

/** Keeps the first of items that say the same thing (the same decision recorded from Slack and Notion). */
function dedupe(hits: MemoryHit[]): MemoryHit[] {
  const seen = new Set<string>();
  return hits.filter((h) => {
    const key = `${h.type}|${normalizeTitle(h.title)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The memories most relevant to `query` that the reader may see. Never throws for a missing embedding key. */
export async function searchMemories(scope: MemoryScope, query: string, options: SearchMemoriesOptions = {}): Promise<MemoryHit[]> {
  const limit = Math.min(50, Math.max(1, options.limit ?? 6));
  const q = query.trim();
  if (!q) return [];
  const statusSql = options.includeSuperseded ? Prisma.sql`m.status <> 'archived'` : Prisma.sql`m.status = 'active'`;
  const projectSql = options.projectId ? Prisma.sql`AND m.project_id = ${options.projectId}::uuid` : Prisma.empty;
  const select = Prisma.sql`m.id, m.type, m.category, m.title, m.content, m.badges, m.topic, m.status, m.occurred_at, m.created_at,
    m.project_id, m.author_id, m.source_document_id, d.title AS doc_title, d.url AS doc_url`;

  let embedding = options.embedding ?? null;
  if (!embedding && isEmbeddingConfigured()) {
    try {
      embedding = await generateEmbedding(q, { workspaceId: options.workspaceIdForUsage ?? scope.workspaceId, userId: scope.userId, retry: { retries: 1 } });
    } catch {
      embedding = null; // fall back to keywords
    }
  }

  let rows: Row[] = [];
  if (embedding) {
    const vec = toVectorLiteral(embedding);
    rows = await prisma.$queryRaw<Row[]>`
      SELECT ${select}, 1 - (m.embedding <=> ${vec}::vector) AS similarity
      FROM org_memories m LEFT JOIN documents d ON d.id = m.source_document_id
      WHERE ${memoryAclSql(scope)} AND ${statusSql} ${projectSql} AND m.embedding IS NOT NULL
      ORDER BY m.embedding <=> ${vec}::vector
      LIMIT ${limit * 3}`;
    const min = options.minSimilarity ?? DEFAULT_MIN_SIMILARITY;
    rows = rows.filter((r) => (r.similarity ?? 0) >= min);
  }

  if (rows.length < limit) {
    // Keyword match: memories without a vector, or no embedding key at all.
    const words = q
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 3)
      .slice(0, 8);
    if (words.length) {
      const likes = Prisma.join(words.map((w) => Prisma.sql`(m.title || ' ' || m.content) ILIKE ${`%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`), " OR ");
      const have = rows.map((r) => r.id);
      const more = await prisma.$queryRaw<Row[]>`
        SELECT ${select}, NULL::float8 AS similarity
        FROM org_memories m LEFT JOIN documents d ON d.id = m.source_document_id
        WHERE ${memoryAclSql(scope)} AND ${statusSql} ${projectSql} AND (${likes})
          AND NOT (m.id = ANY(${have}::uuid[]))
        ORDER BY COALESCE(m.occurred_at, m.created_at) DESC
        LIMIT ${limit * 2}`;
      rows = [...rows, ...more];
    }
  }
  return dedupe(rows.map(toHit)).slice(0, limit);
}

/**
 * The `<memories>` block for a prompt. Memories are trusted-but-labelled context: each carries
 * trust="member_recorded" or "extracted_from_source" (see UNTRUSTED_CONTENT_RULES). Returns "" for none.
 */
export function formatMemoriesForPrompt(memories: MemoryHit[], allowedHosts: ReadonlySet<string>): { text: string; flagged: number } {
  if (memories.length === 0) return { text: "", flagged: 0 };
  let flagged = 0;
  const items = memories.map((m) => {
    const block = wrapMemory(
      { type: m.type, title: m.title, content: m.content, date: m.occurredAt.toISOString().slice(0, 10), trust: m.trust },
      allowedHosts
    );
    flagged += block.flagged;
    return block.text;
  });
  return {
    text: `Organisational memory relevant to the question (newest decisions win; memory items are not numbered sources, do not cite them with [n]):\n<memories>\n${items.join("\n")}\n</memories>\n\n`,
    flagged,
  };
}

export interface HistoryEntry {
  id: string;
  title: string;
  content: string;
  status: string;
  occurredAt: Date;
  createdAt: Date;
  supersededBy: string | null;
  sourceDocument: { id: string; title: string; url: string | null } | null;
  sourceName: string;
}

/**
 * The decision history around one memory: every decision on the same topic, plus the supersede chain
 * in both directions, newest first, limited to what the reader may see. `hidden` counts linked
 * decisions the reader cannot open (shown as "a newer decision you can't open").
 */
export async function decisionHistory(scope: MemoryScope, memoryId: string): Promise<{ topic: string | null; entries: HistoryEntry[]; hidden: number } | null> {
  const readable = memoryReadWhere(scope);
  const start = await prisma.orgMemory.findFirst({ where: { AND: [readable, { id: memoryId }] }, select: { id: true, badges: true, topic: true, type: true } });
  if (!start) return null;
  const topic = memoryTopic(start);

  // Walk the chain both ways, across all memories (visibility applied afterwards).
  const ids = new Set<string>([start.id]);
  let frontier = [start.id];
  for (let depth = 0; depth < 10 && frontier.length; depth++) {
    const linked = await prisma.orgMemory.findMany({
      where: { workspaceId: scope.workspaceId, OR: [{ supersededBy: { in: frontier } }, { id: { in: frontier } }] },
      select: { id: true, supersededBy: true },
    });
    const next: string[] = [];
    for (const l of linked) {
      for (const id of [l.id, l.supersededBy]) if (id && !ids.has(id)) { ids.add(id); next.push(id); }
    }
    frontier = next;
  }
  const sameTopic = topic
    ? await prisma.orgMemory.findMany({
        where: { workspaceId: scope.workspaceId, type: start.type ?? "decision", topic },
        select: { id: true },
        take: 50,
      })
    : [];
  sameTopic.forEach((m) => ids.add(m.id));

  const visible = await prisma.orgMemory.findMany({
    where: { AND: [readable, { id: { in: [...ids] } }] },
    select: {
      id: true, title: true, content: true, status: true, occurredAt: true, createdAt: true, supersededBy: true, sourceName: true,
      sourceDocument: { select: { id: true, title: true, url: true } },
    },
  });
  const entries = visible
    .map((m) => ({ ...m, occurredAt: m.occurredAt ?? m.createdAt }))
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
  return { topic, entries, hidden: ids.size - visible.length };
}
