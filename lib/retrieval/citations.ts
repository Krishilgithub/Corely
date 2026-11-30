/**
 * Citation checks for generated answers (AI-12).
 *
 * The prompt numbers sources 1..n (one per document). After the answer is
 * written we check that every [n] marker points at a real source, drop the
 * ones that don't, and check that text the answer presents as a direct quote
 * actually appears in the source it cites (or, if uncited, in any source).
 */

export interface CitableSource {
  /** 1-based number used in the prompt. */
  index: number;
  /** Everything the model saw for this source. */
  text: string;
}

export interface QuoteCheck {
  quote: string;
  /** Sources the quote is attributed to (empty when uncited). */
  citations: number[];
  verified: boolean;
}

export interface CitationCheck {
  /** Valid source numbers used, in order of first use. */
  cited: number[];
  /** Numbers that matched no source (removed from `text`). */
  invalid: number[];
  quotes: QuoteCheck[];
  /** The answer with invalid markers removed. */
  text: string;
}

const MARKER = /\[(\d{1,3}(?:\s*[,–-]\s*\d{1,3})*)\](?!\()/g;
const QUOTE = /"([^"\n]{12,500})"|“([^”\n]{12,500})”/g;

/** "1, 3-5" → [1, 3, 4, 5]; ranges longer than 20 are not expanded. */
export function parseMarker(body: string): number[] {
  const out: number[] = [];
  for (const part of body.split(",")) {
    const range = part.split(/[–-]/).map((s) => Number.parseInt(s.trim(), 10));
    if (range.length === 2 && range.every(Number.isFinite) && range[1] >= range[0] && range[1] - range[0] <= 20) {
      for (let i = range[0]; i <= range[1]; i++) out.push(i);
    } else {
      for (const r of range) if (Number.isFinite(r)) out.push(r);
    }
  }
  return out;
}

/** Lower-case, letters and digits only, single spaces: for forgiving containment checks. */
export function normaliseForMatch(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** True when the quote (allowing "..." elisions) appears in the text. */
export function quoteAppearsIn(quote: string, text: string): boolean {
  const hay = normaliseForMatch(text);
  const parts = quote
    .split(/\.{3}|…|\[\s*\.\.\.\s*\]/)
    .map(normaliseForMatch)
    .filter((p) => p.length >= 4);
  if (parts.length === 0) return true;
  let from = 0;
  for (const p of parts) {
    const at = hay.indexOf(p, from);
    if (at === -1) return false;
    from = at + p.length;
  }
  return true;
}

/** Markers in the sentence around a quote: after it first, else before it. */
function citationsNear(answer: string, start: number, end: number): number[] {
  const after = answer.slice(end, end + 300);
  const stopAfter = after.search(/[.!?](?=\s|$)|\n/);
  const afterSeg = stopAfter === -1 ? after : after.slice(0, stopAfter + 1);
  // Markers right after the sentence end ("…said "x". [2]") still belong to it.
  const trailing = after.slice(afterSeg.length).match(/^\s*(?:\[\d[^\]]*\]\s*)+/)?.[0] ?? "";
  const nums = [...(afterSeg + trailing).matchAll(MARKER)].flatMap((m) => parseMarker(m[1]));
  if (nums.length) return nums;
  const before = answer.slice(Math.max(0, start - 300), start);
  const lastStop = Math.max(before.lastIndexOf(". "), before.lastIndexOf("\n"));
  const beforeSeg = lastStop === -1 ? before : before.slice(lastStop + 1);
  return [...beforeSeg.matchAll(MARKER)].flatMap((m) => parseMarker(m[1]));
}

export function verifyCitations(answer: string, sources: CitableSource[]): CitationCheck {
  const byIndex = new Map(sources.map((s) => [s.index, s]));
  const cited: number[] = [];
  const invalid: number[] = [];

  const text = answer.replace(MARKER, (_m, body: string) => {
    const nums = parseMarker(body);
    const ok = nums.filter((n) => byIndex.has(n));
    for (const n of nums) {
      if (byIndex.has(n)) {
        if (!cited.includes(n)) cited.push(n);
      } else if (!invalid.includes(n)) invalid.push(n);
    }
    return ok.length ? `[${ok.join(", ")}]` : "";
  })
    // Removing a marker can leave "word ." or double spaces behind.
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ");

  const quotes: QuoteCheck[] = [];
  for (const m of answer.matchAll(QUOTE)) {
    const quote = (m[1] ?? m[2] ?? "").trim();
    if (quote.split(/\s+/).length < 3) continue;
    const start = m.index ?? 0;
    const near = citationsNear(answer, start, start + m[0].length).filter((n) => byIndex.has(n));
    const pool = near.length ? near.map((n) => byIndex.get(n)!) : sources;
    quotes.push({ quote, citations: near, verified: pool.some((s) => quoteAppearsIn(quote, s.text)) });
  }

  return { cited, invalid, quotes, text };
}
