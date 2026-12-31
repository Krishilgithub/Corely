// Claude models a workspace can choose for Ask Noviant answers (Settings → AI).
// Kept free of the SDK import so client components can use the list too.
export const ANSWER_MODELS = [
  { value: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { value: "claude-haiku-5-5", label: "Claude Haiku 5.5 (faster, lower cost)" },
] as const;

export type AnswerModel = (typeof ANSWER_MODELS)[number]["value"];

export const DEFAULT_ANSWER_MODEL: AnswerModel = "claude-opus-5-5";

/** Returns the saved model if it is one we offer, otherwise the default. */
export function normaliseAnswerModel(value: unknown): AnswerModel {
  return ANSWER_MODELS.some((m) => m.value === value) ? (value as AnswerModel) : DEFAULT_ANSWER_MODEL;
}

/**
 * The small, cheap model used inside retrieval: rewriting follow-up questions
 * into standalone queries and reranking candidate passages.
 */
export const RETRIEVAL_MODEL = process.env.CORELY_RETRIEVAL_MODEL || "claude-haiku-5-5";

// ─── Prices ──────────────────────────────────────────────────────────────────

/** US dollars per million tokens. */
export interface ModelPrice {
  input: number;
  output: number;
  /** Writing to the prompt cache (5-minute TTL). */
  cacheWrite: number;
  /** Reading from the prompt cache. */
  cacheRead: number;
  /** Some models charge more once the prompt passes a size. */
  longContext?: { aboveInputTokens: number; input: number; output: number };
}

/**
 * Anthropic first-party list prices (checked 2026-11). Cache writes are 1.25x
 * input. Cache-read prices are published for Opus 5.5 and Sonnet 5.5; for the
 * others we use the same 0.05x ratio (an estimate). Update this table when
 * prices change: every LlmUsage row stores the cost computed at call time.
 */
export const MODEL_PRICES: Record<string, ModelPrice> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  "claude-opus-4-7": { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
  "claude-haiku-5-5": {
    input: 0.1,
    output: 0.5,
    cacheWrite: 0.125,
    cacheRead: 0.005,
    longContext: { aboveInputTokens: 100_000, input: 0.5, output: 2.5 },
  },
  "claude-haiku-4-5": { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 },
};

/** Used for a model missing from the table, so spend is never under-counted as zero. */
const UNKNOWN_MODEL_PRICE: ModelPrice = MODEL_PRICES["claude-opus-5-5"];

/** Price for a model id, tolerating dated or suffixed ids ("claude-opus-5-5-20260101", "...[1m]"). */
export function priceForModel(model: string): ModelPrice {
  if (MODEL_PRICES[model]) return MODEL_PRICES[model];
  const known = Object.keys(MODEL_PRICES)
    .sort((a, b) => b.length - a.length)
    .find((id) => model.startsWith(id));
  return known ? MODEL_PRICES[known] : UNKNOWN_MODEL_PRICE;
}

/** The token counts the Messages API returns in `usage`. */
export interface TokenUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

/** Cost of one call in US dollars, rounded to a millionth of a dollar. */
export function estimateCostUsd(model: string, usage: TokenUsage): number {
  const price = priceForModel(model);
  const input = usage.input_tokens ?? 0;
  const output = usage.output_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const promptTokens = input + cacheWrite + cacheRead;

  const long = price.longContext && promptTokens > price.longContext.aboveInputTokens ? price.longContext : null;
  const inputRate = long ? long.input : price.input;
  const outputRate = long ? long.output : price.output;
  // Cache rates scale with the input rate when the long-context tier applies.
  const scale = long ? long.input / price.input : 1;

  const usd =
    (input * inputRate +
      output * outputRate +
      cacheWrite * price.cacheWrite * scale +
      cacheRead * price.cacheRead * scale) /
    1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}
