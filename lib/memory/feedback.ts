/**
 * The learning loop: thumbs up / down on Ask answers move the documents those answers cited.
 *
 * Document.feedbackScore is recomputed from the ratings themselves, not incremented, so it is exact,
 * idempotent (a changed or cleared rating simply recomputes) and decays on its own:
 *
 *   raw   = Σ over rated answers in the last FEEDBACK_WINDOW_DAYS that cited the document
 *             (+1 helpful, −1 unhelpful) × 0.5^(age / FEEDBACK_HALF_LIFE_DAYS)
 *   score = clamp(raw / FEEDBACK_SATURATION, −1, 1)
 *
 * "Cited" means the answer's sources entry has cited: true (set by citation checking); older answers
 * without that flag count every listed source. A nightly job recomputes documents with a non-zero
 * score so old ratings fade. The score never changes documents.updated_at (raw SQL), which other
 * features read as "the document changed".
 *
 * Retrieval uses feedbackBoost(): a bounded multiplier in [1 − MAX_BOOST, 1 + MAX_BOOST].
 */
import { prisma } from "@/lib/db";

export const FEEDBACK_HALF_LIFE_DAYS = 30;
export const FEEDBACK_WINDOW_DAYS = 180;
/** This much net weighted feedback saturates the score at ±1. */
export const FEEDBACK_SATURATION = 5;
/** The largest change feedback can make to a retrieval score (±15%). */
export const MAX_BOOST = 0.15;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface Rating {
  feedback: "positive" | "negative";
  createdAt: Date;
}

/** Pure: the bounded, decayed score for one document from its ratings. */
export function scoreFromRatings(ratings: Rating[], now = new Date()): number {
  let raw = 0;
  for (const r of ratings) {
    const ageDays = Math.max(0, (now.getTime() - r.createdAt.getTime()) / DAY_MS);
    if (ageDays > FEEDBACK_WINDOW_DAYS) continue;
    const weight = Math.pow(0.5, ageDays / FEEDBACK_HALF_LIFE_DAYS);
    raw += (r.feedback === "positive" ? 1 : -1) * weight;
  }
  const score = Math.max(-1, Math.min(1, raw / FEEDBACK_SATURATION));
  return Math.round(score * 10_000) / 10_000;
}

/** Pure: retrieval multiplier for a stored score (anything out of range is clamped). */
export function boostForScore(score: number | null | undefined): number {
  const s = Number.isFinite(score) ? Math.max(-1, Math.min(1, Number(score))) : 0;
  return 1 + s * MAX_BOOST;
}

/** Document ids an answer cited, from ChatMessage.sources. */
export function citedDocumentIds(sources: unknown): string[] {
  if (!Array.isArray(sources)) return [];
  const entries = sources.filter((s): s is Record<string, unknown> => !!s && typeof s === "object");
  const withFlag = entries.some((s) => typeof s.cited === "boolean");
  const ids = entries
    .filter((s) => !withFlag || s.cited === true)
    .map((s) => s.documentId)
    .filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id));
  return [...new Set(ids)];
}

/** Recomputes feedbackScore for these documents of the workspace from their ratings. */
export async function recomputeFeedbackScores(workspaceId: string, documentIds: string[], now = new Date()): Promise<Map<string, number>> {
  const ids = [...new Set(documentIds)].slice(0, 200);
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const since = new Date(now.getTime() - FEEDBACK_WINDOW_DAYS * DAY_MS);
  for (const id of ids) {
    const needle = JSON.stringify([{ documentId: id }]);
    const rows = await prisma.$queryRaw<Array<{ feedback: string; created_at: Date; sources: unknown }>>`
      SELECT m.feedback, m.created_at, m.sources
      FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
      WHERE s.workspace_id = ${workspaceId}::uuid
        AND m.feedback IN ('positive', 'negative')
        AND m.created_at >= ${since}
        AND m.sources IS NOT NULL AND m.sources @> ${needle}::jsonb
      LIMIT 2000`;
    const ratings = rows
      .filter((r) => citedDocumentIds(r.sources).includes(id))
      .map((r) => ({ feedback: r.feedback as Rating["feedback"], createdAt: r.created_at }));
    const score = scoreFromRatings(ratings, now);
    await prisma.$executeRaw`UPDATE documents SET feedback_score = ${score} WHERE id = ${id}::uuid AND workspace_id = ${workspaceId}::uuid`;
    out.set(id, score);
  }
  return out;
}

/** After a rating changed: recompute the documents the rated answer cited. */
export async function applyMessageFeedback(workspaceId: string, messageId: string): Promise<Map<string, number>> {
  const message = await prisma.chatMessage.findFirst({
    where: { id: messageId, session: { workspaceId } },
    select: { sources: true },
  });
  if (!message) return new Map();
  return recomputeFeedbackScores(workspaceId, citedDocumentIds(message.sources));
}

/** Nightly: let old ratings fade on every document that still has a score. */
export async function decayFeedbackScores(workspaceId: string): Promise<number> {
  const docs = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM documents WHERE workspace_id = ${workspaceId}::uuid AND feedback_score <> 0 LIMIT 2000`;
  for (let i = 0; i < docs.length; i += 200) {
    await recomputeFeedbackScores(workspaceId, docs.slice(i, i + 200).map((d) => d.id));
  }
  return docs.length;
}

/**
 * Retrieval multipliers for these documents (missing ids → 1). Use it to re-weight fused scores:
 *   const boost = await feedbackBoost(chunks.map(c => c.documentId));
 *   chunk.score *= boost.get(chunk.documentId) ?? 1;
 */
export async function feedbackBoost(documentIds: string[]): Promise<Map<string, number>> {
  const ids = [...new Set(documentIds)].filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const rows = await prisma.document.findMany({ where: { id: { in: ids } }, select: { id: true, feedbackScore: true } });
  for (const r of rows) out.set(r.id, boostForScore(r.feedbackScore));
  return out;
}
