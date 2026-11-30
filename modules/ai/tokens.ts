/**
 * Approximate token counting without a tokenizer dependency.
 *
 * BPE tokenizers split words into pieces of roughly four characters and give
 * most punctuation its own token. Counting that way lands within ~15% of real
 * Claude/OpenAI counts for English prose and code, which is enough for chunk
 * sizes and history budgets (never for billing: billing uses the API's usage).
 */
const PIECE = /[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;

export function estimateTokens(text: string): number {
  if (!text) return 0;
  let tokens = 0;
  for (const m of text.matchAll(PIECE)) {
    const piece = m[0];
    // CJK and similar scripts: about one token per character.
    if (/[぀-ヿ㐀-鿿가-힯]/.test(piece)) tokens += piece.length;
    else tokens += Math.max(1, Math.ceil(piece.length / 4));
  }
  return tokens;
}

/** Longest prefix of `text` (cut at a word boundary) that fits in `maxTokens`. */
export function truncateToTokens(text: string, maxTokens: number): string {
  if (estimateTokens(text) <= maxTokens) return text;
  const words = text.split(/(\s+)/);
  let out = "";
  let used = 0;
  for (const w of words) {
    const t = estimateTokens(w);
    if (used + t > maxTokens) break;
    out += w;
    used += t;
  }
  return out.trimEnd() + "…";
}
