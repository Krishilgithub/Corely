/**
 * Pure ranking math for hybrid retrieval: Reciprocal Rank Fusion, an adaptive
 * similarity threshold, and Maximal Marginal Relevance with a per-document cap.
 * No database or network here, so it is unit-tested directly.
 */

/** RRF constant from Cormack et al. (2009); 60 works well across corpora. */
export const RRF_K = 60;

export interface RankedList {
  /** Ids best-first. */
  ids: string[];
  /** Multiplier for this list's contribution (default 1). */
  weight?: number;
}

/**
 * Reciprocal Rank Fusion: score(d) = Σ weight / (k + rank(d)), rank starting at 1.
 * Returns a map id → fused score. Ids repeated inside one list count once (best rank).
 */
export function reciprocalRankFusion(lists: RankedList[], k = RRF_K): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of lists) {
    const weight = list.weight ?? 1;
    const seen = new Set<string>();
    list.ids.forEach((id, i) => {
      if (seen.has(id)) return;
      seen.add(id);
      scores.set(id, (scores.get(id) ?? 0) + weight / (k + i + 1));
    });
  }
  return scores;
}

/** Ids sorted by fused score, best first; ties keep first-seen order. */
export function rankByScore(scores: Map<string, number>): string[] {
  return [...scores.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

// ─── Adaptive threshold ──────────────────────────────────────────────────────

export interface ThresholdOptions {
  /** Below this a vector match is never trusted on its own. */
  floor?: number;
  /** Matches may be at most this far below the best one. */
  maxDrop?: number;
  /** ...or below this fraction of the best one, whichever is more lenient. */
  relative?: number;
  /** The cutoff never needs to be above this (strong matches all pass). */
  ceiling?: number;
}

/**
 * Tuned for OpenAI text-embedding-3-small, whose cosine similarities for a good
 * match usually sit around 0.35–0.65 (the old fixed 0.55 dropped many good
 * matches, and the 0.4 in search let noise through when nothing was close).
 */
export const DEFAULT_THRESHOLD: Required<ThresholdOptions> = {
  floor: 0.25,
  maxDrop: 0.15,
  relative: 0.75,
  ceiling: 0.5,
};

/**
 * The similarity a vector-only match needs, given every candidate's similarity.
 * Relative to the best match (so a corpus where everything scores lower still
 * answers), never below the floor (so unrelated questions get "no knowledge"),
 * and never above the ceiling (so a single great match doesn't exclude good ones).
 * Returns Infinity when there are no scores or the best one is under the floor.
 */
export function adaptiveThreshold(similarities: number[], opts: ThresholdOptions = {}): number {
  const o = { ...DEFAULT_THRESHOLD, ...opts };
  const finite = similarities.filter((s) => Number.isFinite(s));
  if (finite.length === 0) return Infinity;
  const top = Math.max(...finite);
  if (top < o.floor) return Infinity;
  const lenient = Math.min(top - o.maxDrop, top * o.relative);
  return Math.max(o.floor, Math.min(lenient, o.ceiling));
}

// ─── MMR ─────────────────────────────────────────────────────────────────────

export interface MmrCandidate {
  id: string;
  documentId: string;
  /** Relevance to the query, any scale (normalised internally). */
  score: number;
  /** Text used for redundancy, e.g. the chunk content. */
  text: string;
}

export interface MmrOptions {
  /** How many to pick. */
  limit: number;
  /** 1 = relevance only, 0 = diversity only. */
  lambda?: number;
  /** Hard cap on picks from one document. */
  maxPerDocument?: number;
  /** Extra redundancy for two passages of the same document (0..1). */
  sameDocumentPenalty?: number;
}

const WORD = /[\p{L}\p{N}]{2,}/gu;

/** Lower-cased word set of a text. */
export function wordSet(text: string): Set<string> {
  return new Set((text.toLowerCase().match(WORD) ?? []).slice(0, 2000));
}

/** Jaccard similarity of two word sets (0..1). */
export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const w of small) if (large.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Maximal Marginal Relevance: repeatedly picks the candidate with the best
 * λ·relevance − (1−λ)·max-similarity-to-already-picked, so near-duplicate
 * passages and one long document cannot fill every slot. A hard per-document
 * cap backs it up. Returns ids in pick order.
 */
export function mmrSelect(candidates: MmrCandidate[], opts: MmrOptions): string[] {
  const lambda = opts.lambda ?? 0.7;
  const maxPerDoc = opts.maxPerDocument ?? 3;
  const samePenalty = opts.sameDocumentPenalty ?? 0.35;
  if (candidates.length === 0 || opts.limit <= 0) return [];

  // Relevance relative to the best candidate (not min-max: that would push the
  // weakest candidate to 0 and let near-duplicates beat it).
  const min = Math.min(0, ...candidates.map((c) => c.score));
  const max = Math.max(...candidates.map((c) => c.score - min));
  const rel = new Map(candidates.map((c) => [c.id, max > 0 ? (c.score - min) / max : 1]));
  const words = new Map(candidates.map((c) => [c.id, wordSet(c.text)]));

  const picked: MmrCandidate[] = [];
  const perDoc = new Map<string, number>();
  const remaining = [...candidates];

  while (picked.length < opts.limit && remaining.length > 0) {
    let bestIdx = -1;
    let bestValue = -Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const c = remaining[i];
      if ((perDoc.get(c.documentId) ?? 0) >= maxPerDoc) continue;
      let redundancy = 0;
      for (const p of picked) {
        let sim = jaccard(words.get(c.id)!, words.get(p.id)!);
        if (p.documentId === c.documentId) sim = Math.min(1, sim + samePenalty);
        if (sim > redundancy) redundancy = sim;
      }
      const value = lambda * rel.get(c.id)! - (1 - lambda) * redundancy;
      if (value > bestValue) {
        bestValue = value;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break; // every remaining candidate is from a capped document
    const [chosen] = remaining.splice(bestIdx, 1);
    picked.push(chosen);
    perDoc.set(chosen.documentId, (perDoc.get(chosen.documentId) ?? 0) + 1);
  }
  return picked.map((c) => c.id);
}
