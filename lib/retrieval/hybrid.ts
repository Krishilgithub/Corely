import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { generateEmbedding, EMBEDDING_MODEL } from "@/lib/embeddings";
import { documentAclSql, type DocumentAccessContext } from "@/lib/document-access";
import { adaptiveThreshold, mmrSelect, rankByScore, reciprocalRankFusion } from "./fusion";
import { extractIdentifiers, likePattern, normaliseQuery } from "./query";
import { rerankPassages, type RerankContext } from "./rerank";
import { feedbackBoost } from "@/lib/memory/feedback";

/**
 * Hybrid retrieval (AI-06): pgvector similarity + Postgres full-text search +
 * exact identifier matches (pg_trgm), fused with Reciprocal Rank Fusion,
 * filtered by an adaptive similarity threshold, optionally reranked by a small
 * Claude model, and diversified with MMR so one document cannot take every slot.
 *
 * Every query is restricted to `sourceIds`, which the caller must already have
 * limited to sources the user may read, and to documents the user may open in
 * their tool (`access`, CON-02). Both filters sit in each retriever's WHERE
 * clause, before ORDER BY / LIMIT: a document the user can't open never takes a
 * candidate slot. Get both from resolveRetrievalScope.
 * Feedback (AI-09 learning loop): after fusion (and rerank), each candidate's score is multiplied by
 * its document's bounded feedbackBoost (lib/memory/feedback.ts, 1 ± MAX_BOOST) before MMR. Only
 * candidates that already passed scope, ACL and relevance checks are re-weighted, so ratings
 * reorder results but never let in a chunk that would otherwise be filtered out.
 * Vector matches only use chunks embedded with the current EMBEDDING_MODEL
 * (or legacy rows with no model recorded).
 * Indexes: prisma/sql/020_search.sql, prisma/sql/030_document_access.sql.
 */

export interface RetrievedChunk {
  id: string;
  content: string;
  documentId: string;
  sourceId: string;
  metadata: Record<string, unknown>;
  chunkIndex: number;
  createdAt: Date;
  /** The chunk's own time in its tool (e.g. a Slack message), when the connector stored one. */
  chunkSourceUpdatedAt: Date | null;
  documentSourceUpdatedAt: Date | null;
  documentUpdatedAt: Date | null;
  documentTitle: string | null;
  documentUrl: string | null;
  documentFileType: string | null;
  sourceKind: string | null;
  sourceName: string | null;
  /** Cosine similarity to the query embedding (null when no embedding was available). */
  similarity: number | null;
  ftsRank: number | null;
  identifierHits: number;
  matchedBy: Array<"vector" | "keyword" | "identifier">;
  /** Reranker relevance 0..10, when reranking ran. */
  rerankScore: number | null;
  /** Final ranking score (0..1 before the bounded feedback multiplier, which can lift it slightly above 1). */
  score: number;
}

export interface HybridSearchOptions {
  workspaceId: string;
  query: string;
  /** Sources the caller may read, already intersected with any user filter. */
  sourceIds: string[];
  /** The reader's own sources and principals, for document ACLs (from resolveRetrievalScope). */
  access: Pick<DocumentAccessContext, "ownedSourceIds" | "principals">;
  projectId?: string | null;
  /** Results returned (default 8). */
  limit?: number;
  /** Candidates fetched from each retriever (default 40). */
  candidates?: number;
  maxPerDocument?: number;
  /** Rerank with Claude Haiku; pass the usage context to enable it. */
  rerank?: RerankContext | null;
  /** Pre-computed query embedding (skips the embedding call). */
  embedding?: number[];
}

export interface HybridSearchDiagnostics {
  vectorCandidates: number;
  keywordCandidates: number;
  identifierCandidates: number;
  eligible: number;
  cutoff: number | null;
  reranked: boolean;
  embeddingFailed: boolean;
  identifiers: number;
  /** Candidates whose score feedback moved (absent when no candidate reached that step). */
  feedbackBoosted?: number;
}

/** Hard bounds on the feedback multiplier, whatever feedbackBoost returns. */
const FEEDBACK_BOOST_MIN = 0.8;
const FEEDBACK_BOOST_MAX = 1.2;

/**
 * Re-weight eligible candidates by their documents' feedback (bounded) and re-sort. A failed lookup
 * leaves the ranking as it was: feedback is a nudge, never a reason to fail a search.
 */
export async function applyFeedbackBoost<T extends { documentId: string; score: number }>(
  candidates: T[],
  lookup: (documentIds: string[]) => Promise<Map<string, number>> = feedbackBoost
): Promise<{ candidates: T[]; boosted: number }> {
  if (candidates.length === 0) return { candidates, boosted: 0 };
  let boosts: Map<string, number>;
  try {
    boosts = await lookup([...new Set(candidates.map((c) => c.documentId))]);
  } catch (err) {
    console.error("[retrieval] feedback boost skipped:", err instanceof Error ? err.message : "unknown error");
    return { candidates, boosted: 0 };
  }
  let boosted = 0;
  const out = candidates.map((c) => {
    const raw = boosts.get(c.documentId);
    const b = typeof raw === "number" && Number.isFinite(raw) ? Math.min(FEEDBACK_BOOST_MAX, Math.max(FEEDBACK_BOOST_MIN, raw)) : 1;
    if (b === 1) return c;
    boosted++;
    return { ...c, score: c.score * b };
  });
  // Stable: equal scores keep the fused order.
  return { candidates: out.map((c, i) => ({ c, i })).sort((a, b) => b.c.score - a.c.score || a.i - b.i).map((x) => x.c), boosted };
}

export interface HybridSearchResult {
  chunks: RetrievedChunk[];
  diagnostics: HybridSearchDiagnostics;
}

/** Reranker relevance below this drops a passage. */
const RERANK_MIN = 2;
const RERANK_TOP = 24;

interface DetailRow {
  id: string;
  content: string;
  document_id: string;
  source_id: string;
  metadata: unknown;
  chunk_index: number;
  created_at: Date;
  chunk_source_updated_at: Date | null;
  document_source_updated_at: Date | null;
  document_updated_at: Date | null;
  document_title: string | null;
  document_url: string | null;
  document_file_type: string | null;
  source_kind: string | null;
  source_name: string | null;
  similarity: number | null;
}

/** HNSW candidates examined per vector query; filters run inside the scan, so give it room. */
const HNSW_EF_SEARCH = 200;

function scopeSql(opts: Pick<HybridSearchOptions, "workspaceId" | "sourceIds" | "projectId" | "access">) {
  return Prisma.sql`dc.workspace_id = ${opts.workspaceId}::uuid
    AND dc.source_id = ANY(${opts.sourceIds}::uuid[])
    AND ${documentAclSql(opts.access, Prisma.sql`dc.document_id`)}
    ${opts.projectId
      ? Prisma.sql`AND EXISTS (SELECT 1 FROM document_projects dp WHERE dp.document_id = dc.document_id AND dp.project_id = ${opts.projectId}::uuid AND dp.status = 'confirmed')`
      : Prisma.empty}`;
}

function emptyResult(extra: Partial<HybridSearchDiagnostics> = {}): HybridSearchResult {
  return {
    chunks: [],
    diagnostics: {
      vectorCandidates: 0,
      keywordCandidates: 0,
      identifierCandidates: 0,
      eligible: 0,
      cutoff: null,
      reranked: false,
      embeddingFailed: false,
      identifiers: 0,
      ...extra,
    },
  };
}

/** Chunks whose vector came from the current model (NULL = written before models were recorded). */
const currentModelSql = Prisma.sql`(dc.embedding_model IS NULL OR dc.embedding_model = ${EMBEDDING_MODEL})`;

/**
 * Nearest chunks by cosine distance. The scope and ACL filters run inside the HNSW scan, which
 * only examines ef_search candidates; raising it for this transaction keeps restricted or
 * out-of-scope chunks from starving the result (pgvector < 0.8 has no iterative scan).
 */
async function vectorCandidates(vectorLiteral: string, scope: Prisma.Sql, n: number) {
  const [, rows] = await prisma.$transaction([
    prisma.$executeRawUnsafe(`SET LOCAL hnsw.ef_search = ${Math.min(1000, Math.max(HNSW_EF_SEARCH, Math.floor(n)))}`),
    prisma.$queryRaw<{ id: string; similarity: number }[]>`
      SELECT dc.id, 1 - (dc.embedding <=> ${vectorLiteral}::vector) AS similarity
      FROM document_chunks dc
      WHERE ${scope} AND dc.embedding IS NOT NULL AND ${currentModelSql}
      ORDER BY dc.embedding <=> ${vectorLiteral}::vector
      LIMIT ${n}`,
  ]);
  return rows;
}

export async function hybridSearch(opts: HybridSearchOptions): Promise<HybridSearchResult> {
  const query = normaliseQuery(opts.query);
  const limit = opts.limit ?? 8;
  const n = opts.candidates ?? 40;
  if (!query || opts.sourceIds.length === 0 || limit <= 0) return emptyResult();
  const scope = scopeSql(opts);

  // 1. Query embedding. If it fails (missing key, provider outage), keyword
  //    retrieval still answers instead of the whole request failing.
  let embedding = opts.embedding ?? null;
  let embeddingFailed = false;
  if (!embedding) {
    try {
      embedding = await generateEmbedding(query);
    } catch (err) {
      embeddingFailed = true;
      console.warn("[retrieval] query embedding failed, using keyword search only:", err instanceof Error ? err.name : "error");
    }
  }
  const vectorLiteral = embedding ? `[${embedding.join(",")}]` : null;
  const identifiers = extractIdentifiers(opts.query);
  const patterns = identifiers.map(likePattern);

  // 2. Three retrievers in parallel; each returns ids best-first.
  const [vectorRows, ftsRows, identRows] = await Promise.all([
    vectorLiteral
      ? vectorCandidates(vectorLiteral, scope, n)
      : Promise.resolve([]),
    prisma.$queryRaw<{ id: string; rank: number; all_terms: boolean }[]>`
      WITH q AS (
        SELECT websearch_to_tsquery('english', ${query}) AS strict_q,
               NULLIF(replace(plainto_tsquery('english', ${query})::text, ' & ', ' | '), '')::tsquery AS any_q
      )
      SELECT dc.id,
             ts_rank_cd(to_tsvector('english', dc.content), q.any_q, 1) AS rank,
             (numnode(q.strict_q) > 0 AND to_tsvector('english', dc.content) @@ q.strict_q) AS all_terms
      FROM document_chunks dc, q
      WHERE q.any_q IS NOT NULL AND ${scope}
        AND to_tsvector('english', dc.content) @@ q.any_q
      ORDER BY rank DESC
      LIMIT ${n}`,
    patterns.length > 0
      ? prisma.$queryRaw<{ id: string; hits: number }[]>`
          SELECT dc.id,
                 (SELECT count(*) FROM unnest(${patterns}::text[]) p WHERE dc.content ILIKE p)::int AS hits
          FROM document_chunks dc
          WHERE ${scope} AND dc.content ILIKE ANY(${patterns}::text[])
          ORDER BY hits DESC, dc.created_at DESC
          LIMIT ${n}`
      : Promise.resolve([]),
  ]);

  const counts = {
    vectorCandidates: vectorRows.length,
    keywordCandidates: ftsRows.length,
    identifierCandidates: identRows.length,
    identifiers: identifiers.length,
    embeddingFailed,
  };

  const fused = reciprocalRankFusion([
    { ids: vectorRows.map((r) => r.id), weight: 1 },
    { ids: ftsRows.map((r) => r.id), weight: 1 },
    { ids: identRows.map((r) => r.id), weight: 1.2 },
  ]);
  if (fused.size === 0) return emptyResult(counts);

  // 3. Eligibility: a strong-enough vector match, or hard keyword evidence
  //    (every query term present, or an exact identifier).
  const vectorSim = new Map(vectorRows.map((r) => [r.id, Number(r.similarity)]));
  const fts = new Map(ftsRows.map((r) => [r.id, r]));
  const ident = new Map(identRows.map((r) => [r.id, Number(r.hits)]));
  const cutoff = vectorRows.length > 0 ? adaptiveThreshold(vectorRows.map((r) => Number(r.similarity))) : Infinity;
  const maxFtsRank = Math.max(0, ...ftsRows.map((r) => Number(r.rank)));

  const isEligible = (id: string, similarity: number | null) => {
    if ((ident.get(id) ?? 0) > 0) return true;
    const f = fts.get(id);
    if (f?.all_terms) return true;
    if (similarity !== null && similarity >= cutoff) return true;
    // No embedding at all: fall back to the stronger full-text matches.
    if (!vectorLiteral && f && maxFtsRank > 0 && Number(f.rank) >= maxFtsRank * 0.5) return true;
    return false;
  };

  // 4. Load the candidates (re-checking scope) with similarity for keyword-only hits.
  const ids = rankByScore(fused);
  const details = await prisma.$queryRaw<DetailRow[]>`
    SELECT dc.id, dc.content, dc.document_id, dc.source_id, dc.metadata, dc.chunk_index, dc.created_at,
           dc.source_updated_at AS chunk_source_updated_at,
           d.source_updated_at AS document_source_updated_at,
           d.updated_at AS document_updated_at,
           d.title AS document_title, d.url AS document_url, d.file_type AS document_file_type,
           s.type AS source_kind, s.name AS source_name,
           ${vectorLiteral
             ? Prisma.sql`CASE WHEN dc.embedding IS NULL OR NOT ${currentModelSql} THEN NULL ELSE 1 - (dc.embedding <=> ${vectorLiteral}::vector) END`
             : Prisma.sql`NULL::float8`} AS similarity
    FROM document_chunks dc
    JOIN documents d ON d.id = dc.document_id
    LEFT JOIN sources s ON s.id = dc.source_id
    WHERE dc.id = ANY(${ids}::uuid[]) AND ${scope}`;
  const byId = new Map(details.map((d) => [d.id, d]));

  const fusedMax = Math.max(...fused.values());
  let candidates: RetrievedChunk[] = [];
  for (const id of ids) {
    const d = byId.get(id);
    if (!d) continue;
    const similarity = d.similarity === null ? vectorSim.get(id) ?? null : Number(d.similarity);
    if (!isEligible(id, similarity)) continue;
    const matchedBy: RetrievedChunk["matchedBy"] = [];
    if (vectorSim.has(id)) matchedBy.push("vector");
    if (fts.has(id)) matchedBy.push("keyword");
    if (ident.has(id)) matchedBy.push("identifier");
    candidates.push({
      id,
      content: d.content,
      documentId: d.document_id,
      sourceId: d.source_id,
      metadata: d.metadata && typeof d.metadata === "object" && !Array.isArray(d.metadata) ? (d.metadata as Record<string, unknown>) : {},
      chunkIndex: d.chunk_index,
      createdAt: new Date(d.created_at),
      chunkSourceUpdatedAt: d.chunk_source_updated_at ? new Date(d.chunk_source_updated_at) : null,
      documentSourceUpdatedAt: d.document_source_updated_at ? new Date(d.document_source_updated_at) : null,
      documentUpdatedAt: d.document_updated_at ? new Date(d.document_updated_at) : null,
      documentTitle: d.document_title,
      documentUrl: d.document_url,
      documentFileType: d.document_file_type,
      sourceKind: d.source_kind,
      sourceName: d.source_name,
      similarity,
      ftsRank: fts.has(id) ? Number(fts.get(id)!.rank) : null,
      identifierHits: ident.get(id) ?? 0,
      matchedBy,
      rerankScore: null,
      score: fused.get(id)! / fusedMax,
    });
  }
  const eligible = candidates.length;

  // 5. Optional rerank of the top candidates.
  let reranked = false;
  if (opts.rerank && candidates.length > 1) {
    const top = candidates.slice(0, RERANK_TOP);
    const scores = await rerankPassages(
      opts.query,
      top.map((c) => ({
        id: c.id,
        title: (c.metadata.document_title as string | undefined) ?? c.documentTitle ?? "",
        text: c.content,
      })),
      opts.rerank
    );
    if (scores) {
      reranked = true;
      candidates = top
        .filter((c) => (scores.get(c.id) ?? 0) >= RERANK_MIN)
        .map((c) => {
          const r = scores.get(c.id) ?? 0;
          return { ...c, rerankScore: r, score: 0.6 * (r / 10) + 0.4 * c.score };
        });
    }
  }

  // 6. Learning loop: bounded feedback multipliers on the eligible candidates only.
  const feedback = await applyFeedbackBoost(candidates);
  candidates = feedback.candidates;

  // 7. Diversity: MMR with a per-document cap.
  const order = mmrSelect(
    candidates.map((c) => ({ id: c.id, documentId: c.documentId, score: c.score, text: c.content })),
    { limit, maxPerDocument: opts.maxPerDocument ?? 3 }
  );
  const pick = new Map(candidates.map((c) => [c.id, c]));
  return {
    chunks: order.map((id) => pick.get(id)!),
    diagnostics: {
      ...counts,
      eligible,
      cutoff: Number.isFinite(cutoff) ? Math.round(cutoff * 1000) / 1000 : null,
      reranked,
      feedbackBoosted: feedback.boosted,
    },
  };
}
