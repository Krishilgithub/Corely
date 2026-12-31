import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

/**
 * Answer quality loop: one row per saved Ask Noviant answer (answer_metrics) with how fast it came,
 * how strong retrieval was and how well it was cited. Numbers only, never question or answer text.
 *
 * Writing never breaks an answer: a failed insert is logged and dropped. Until the answer_metrics
 * table exists in a database, recording is skipped and the summary reports `available: false`.
 */

export type AnswerOutcome = "answered" | "no_knowledge" | "refusal";

export interface AnswerMetricInput {
  workspaceId: string;
  messageId: string;
  userId?: string | null;
  outcome: AnswerOutcome;
  totalMs: number;
  firstTokenMs?: number | null;
  retrievalMs?: number | null;
  chunks?: number;
  documents?: number;
  topScore?: number | null;
  cited?: number;
  invalidCitations?: number;
  unverifiedQuotes?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  model?: string | null;
  rewritten?: boolean;
  embeddingFailed?: boolean;
}

/** Postgres "relation does not exist", surfaced by Prisma as P2021 (table) or a raw 42P01. */
export function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; meta?: { code?: string }; message?: string } | null;
  return e?.code === "P2021" || e?.meta?.code === "42P01" || /answer_metrics.*does not exist/i.test(e?.message ?? "");
}

const int = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);

export async function recordAnswerMetric(input: AnswerMetricInput): Promise<void> {
  try {
    await prisma.answerMetric.create({
      data: {
        workspaceId: input.workspaceId,
        messageId: input.messageId,
        userId: input.userId ?? null,
        outcome: input.outcome,
        totalMs: int(input.totalMs),
        firstTokenMs: input.firstTokenMs == null ? null : int(input.firstTokenMs),
        retrievalMs: input.retrievalMs == null ? null : int(input.retrievalMs),
        chunks: int(input.chunks),
        documents: int(input.documents),
        topScore: typeof input.topScore === "number" && Number.isFinite(input.topScore) ? Math.round(input.topScore * 1000) / 1000 : null,
        cited: int(input.cited),
        invalidCitations: int(input.invalidCitations),
        unverifiedQuotes: int(input.unverifiedQuotes),
        inputTokens: int(input.inputTokens),
        outputTokens: int(input.outputTokens),
        cacheReadTokens: int(input.cacheReadTokens),
        model: input.model ?? null,
        rewritten: Boolean(input.rewritten),
        embeddingFailed: Boolean(input.embeddingFailed),
      },
    });
  } catch (err) {
    if (isMissingTable(err)) return;
    console.error("[answer-metrics] record failed:", err instanceof Error ? err.name : "error");
  }
}

/** The value below which `p` of the sorted values fall (nearest rank). Null for no values. */
export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[rank];
}

const ratio = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 1000 : null);
const mean = (values: number[]) => (values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 1000) / 1000 : null);

export interface QualityRow {
  outcome: string;
  totalMs: number;
  firstTokenMs: number | null;
  topScore: number | null;
  cited: number;
  invalidCitations: number;
  unverifiedQuotes: number;
  inputTokens: number;
  cacheReadTokens: number;
  embeddingFailed: boolean;
  createdAt: Date;
  feedback: string | null;
}

export interface QualitySummary {
  answers: number;
  /** Share of answers that said nothing relevant was found. */
  noAnswerRate: number | null;
  /** Share of real answers that cite at least one source. */
  citedRate: number | null;
  /** Share of real answers with a citation that points nowhere or a quote not found in its source. */
  citationIssueRate: number | null;
  latency: { p50: number | null; p95: number | null; firstTokenP50: number | null; firstTokenP95: number | null };
  /** Share of prompt tokens served from the prompt cache. */
  cacheHitRate: number | null;
  /** Share of answers where the embedding call failed and search fell back to keywords. */
  keywordFallbackRate: number | null;
  feedback: {
    rated: number;
    helpful: number;
    unhelpful: number;
    helpfulRate: number | null;
    /** Mean top retrieval score of answers people rated helpful vs not helpful. */
    helpfulTopScore: number | null;
    unhelpfulTopScore: number | null;
  };
  /** One point per day (UTC), oldest first: answers, no-answer share, p95 latency. */
  daily: { day: string; answers: number; noAnswerRate: number | null; p95: number | null }[];
}

/** Turns metric rows (with each answer's thumbs) into the numbers Settings → Answer quality shows. */
export function summarizeQuality(rows: QualityRow[], days: number, now = new Date()): QualitySummary {
  const answered = rows.filter((r) => r.outcome === "answered");
  const totals = rows.map((r) => r.totalMs).sort((a, b) => a - b);
  const firsts = answered.map((r) => r.firstTokenMs).filter((v): v is number => v != null).sort((a, b) => a - b);
  const input = rows.reduce((a, r) => a + r.inputTokens + r.cacheReadTokens, 0);
  const cacheRead = rows.reduce((a, r) => a + r.cacheReadTokens, 0);
  const helpful = rows.filter((r) => r.feedback === "positive");
  const unhelpful = rows.filter((r) => r.feedback === "negative");
  const scores = (list: QualityRow[]) => list.map((r) => r.topScore).filter((v): v is number => v != null);

  const byDay = new Map<string, QualityRow[]>();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86_400_000);
    byDay.set(d.toISOString().slice(0, 10), []);
  }
  for (const r of rows) byDay.get(r.createdAt.toISOString().slice(0, 10))?.push(r);

  return {
    answers: rows.length,
    noAnswerRate: ratio(rows.filter((r) => r.outcome === "no_knowledge").length, rows.length),
    citedRate: ratio(answered.filter((r) => r.cited > 0).length, answered.length),
    citationIssueRate: ratio(answered.filter((r) => r.invalidCitations > 0 || r.unverifiedQuotes > 0).length, answered.length),
    latency: {
      p50: percentile(totals, 0.5),
      p95: percentile(totals, 0.95),
      firstTokenP50: percentile(firsts, 0.5),
      firstTokenP95: percentile(firsts, 0.95),
    },
    cacheHitRate: ratio(cacheRead, input),
    keywordFallbackRate: ratio(rows.filter((r) => r.embeddingFailed).length, rows.length),
    feedback: {
      rated: helpful.length + unhelpful.length,
      helpful: helpful.length,
      unhelpful: unhelpful.length,
      helpfulRate: ratio(helpful.length, helpful.length + unhelpful.length),
      helpfulTopScore: mean(scores(helpful)),
      unhelpfulTopScore: mean(scores(unhelpful)),
    },
    daily: [...byDay.entries()].map(([day, list]) => ({
      day,
      answers: list.length,
      noAnswerRate: ratio(list.filter((r) => r.outcome === "no_knowledge").length, list.length),
      p95: percentile(list.map((r) => r.totalMs).sort((a, b) => a - b), 0.95),
    })),
  };
}

/** The workspace's quality summary for the last `days` days, or `available: false` before the table exists. */
export async function workspaceQuality(workspaceId: string, days: number): Promise<({ available: true } & QualitySummary) | { available: false }> {
  const since = new Date(Date.now() - days * 86_400_000);
  try {
    const rows = await prisma.answerMetric.findMany({
      where: { workspaceId, createdAt: { gte: since } },
      orderBy: { createdAt: "asc" },
      take: 20_000,
      select: {
        outcome: true,
        totalMs: true,
        firstTokenMs: true,
        topScore: true,
        cited: true,
        invalidCitations: true,
        unverifiedQuotes: true,
        inputTokens: true,
        cacheReadTokens: true,
        embeddingFailed: true,
        createdAt: true,
        message: { select: { feedback: true } },
      },
    });
    const flat = rows.map(({ message, ...r }) => ({ ...r, feedback: message.feedback }));
    return { available: true, ...summarizeQuality(flat, days) };
  } catch (err) {
    if (isMissingTable(err) || (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2021")) return { available: false };
    throw err;
  }
}
