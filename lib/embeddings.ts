import OpenAI from "openai";
import { prisma } from "@/lib/db";
import { withRetry, isTransientError, errorStatus, type RetryOptions } from "@/lib/retry";

/**
 * Search embeddings (AI-11, CON-15). Answers and memory extraction use Claude (lib/anthropic.ts);
 * Anthropic has no embeddings API, so indexing and search need OPENAI_API_KEY.
 *
 * - ONE model. Every chunk records it in document_chunks.embedding_model, and there is no fallback
 *   to another model: vectors from different models live in different spaces and must never be
 *   compared. Changing the model means re-embedding everything (scripts/reindex.ts).
 * - Batched: the embeddings API takes an array of inputs, so a document is one or a few calls.
 * - Retried with backoff on 429/5xx/network errors, honouring Retry-After (lib/retry.ts).
 * - Usage is recorded in llm_usage (feature "embedding") when a workspace is given.
 */

export const EMBEDDING_MODEL = "text-embedding-3-small";
export const EMBEDDING_DIMENSIONS = 1536;
/** USD per 1M input tokens for EMBEDDING_MODEL (OpenAI price list). */
const EMBEDDING_USD_PER_MTOK = 0.02;

/** One input is cut to this many characters (~2k tokens, well under the model's 8191-token limit). */
const MAX_INPUT_CHARS = 8000;
/** Per-request limits: the API allows 2048 inputs / 300k tokens; stay well below. */
const MAX_BATCH_INPUTS = 256;
const MAX_BATCH_CHARS = 400_000;

/** Raised when embeddings cannot work at all (no key, wrong key, model unavailable). Not retryable. */
export class EmbeddingConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddingConfigError";
  }
}

export interface EmbeddingContext {
  /** Records usage in llm_usage for this workspace. Omit to skip recording. */
  workspaceId?: string | null;
  userId?: string | null;
  /** llm_usage.feature; defaults to "embedding". */
  feature?: string;
  /** Override the retry policy (tests, latency-sensitive callers like search). */
  retry?: RetryOptions;
}

export function isEmbeddingConfigured(): boolean {
  return Boolean(process.env.OPENAI_API_KEY?.trim());
}

const globalForOpenAI = globalThis as unknown as { corelyEmbeddingsClient?: OpenAI };

function client(): OpenAI {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new EmbeddingConfigError(
      `OPENAI_API_KEY is not set. Indexing and search need it to create embeddings with ${EMBEDDING_MODEL}.`
    );
  }
  if (!globalForOpenAI.corelyEmbeddingsClient) {
    // maxRetries 0: lib/retry.ts is the single retry policy, so attempts are not multiplied.
    globalForOpenAI.corelyEmbeddingsClient = new OpenAI({ apiKey, maxRetries: 0, timeout: 60_000 });
  }
  return globalForOpenAI.corelyEmbeddingsClient;
}

/** Turn provider errors into clear, secret-free messages; config problems become EmbeddingConfigError. */
function normaliseError(err: unknown): Error {
  if (err instanceof EmbeddingConfigError) return err;
  const status = errorStatus(err);
  if (status === 401) return new EmbeddingConfigError("OpenAI rejected OPENAI_API_KEY (401). Check the key.");
  if (status === 403 || status === 404) {
    return new EmbeddingConfigError(
      `The OpenAI key cannot use ${EMBEDDING_MODEL} (${status}). Enable the model for this key's project; Noviant does not fall back to another model.`
    );
  }
  if (status === 429) return Object.assign(new Error("OpenAI embeddings rate limit or quota exceeded (429)."), { status });
  if (status && status >= 500) return Object.assign(new Error(`OpenAI embeddings service error (${status}).`), { status });
  return err instanceof Error ? err : new Error(String(err));
}

function prepare(text: string): string {
  const t = text.slice(0, MAX_INPUT_CHARS).trim();
  // The API rejects empty strings; a single space embeds to a neutral vector.
  return t.length > 0 ? t : " ";
}

function batches(inputs: string[]): string[][] {
  const out: string[][] = [];
  let current: string[] = [];
  let chars = 0;
  for (const input of inputs) {
    if (current.length > 0 && (current.length >= MAX_BATCH_INPUTS || chars + input.length > MAX_BATCH_CHARS)) {
      out.push(current);
      current = [];
      chars = 0;
    }
    current.push(input);
    chars += input.length;
  }
  if (current.length > 0) out.push(current);
  return out;
}

async function recordUsage(ctx: EmbeddingContext, tokens: number) {
  if (!ctx.workspaceId || tokens <= 0) return;
  try {
    await prisma.llmUsage.create({
      data: {
        workspaceId: ctx.workspaceId,
        userId: ctx.userId ?? null,
        feature: ctx.feature ?? "embedding",
        model: EMBEDDING_MODEL,
        inputTokens: tokens,
        outputTokens: 0,
        costUsd: (tokens / 1_000_000) * EMBEDDING_USD_PER_MTOK,
      },
    });
  } catch (err) {
    // Metering must never break indexing.
    console.error("[Embeddings] Could not record usage:", err instanceof Error ? err.message : err);
  }
}

/**
 * Embed many texts, in order. Throws EmbeddingConfigError for configuration problems, or the
 * last provider error after retries. Never returns vectors from a different model.
 */
export async function generateEmbeddings(texts: string[], ctx: EmbeddingContext = {}): Promise<number[][]> {
  if (texts.length === 0) return [];
  const openai = client();
  const result: number[][] = [];
  let tokens = 0;

  try {
    for (const batch of batches(texts.map(prepare))) {
      const response = await withRetry(
        () => openai.embeddings.create({ model: EMBEDDING_MODEL, input: batch, encoding_format: "float" }),
        {
          retries: 5,
          baseMs: 1000,
          maxMs: 30_000,
          isRetryable: err => {
            const s = errorStatus(err);
            if (s === 401 || s === 403 || s === 404 || s === 400) return false;
            return isTransientError(err);
          },
          ...ctx.retry,
        }
      );
      if (response.data.length !== batch.length) {
        throw new Error(`OpenAI returned ${response.data.length} embeddings for ${batch.length} inputs.`);
      }
      const ordered = [...response.data].sort((a, b) => a.index - b.index);
      for (const item of ordered) {
        if (!Array.isArray(item.embedding) || item.embedding.length !== EMBEDDING_DIMENSIONS) {
          throw new EmbeddingConfigError(
            `Expected ${EMBEDDING_DIMENSIONS}-dimension vectors from ${EMBEDDING_MODEL}, got ${Array.isArray(item.embedding) ? item.embedding.length : "none"}.`
          );
        }
        result.push(item.embedding);
      }
      tokens += response.usage?.prompt_tokens ?? 0;
    }
  } catch (err) {
    throw normaliseError(err);
  } finally {
    await recordUsage(ctx, tokens);
  }
  return result;
}

/** Embed one text (search queries). Same model, retry and error rules as generateEmbeddings. */
export async function generateEmbedding(text: string, ctx: EmbeddingContext = {}): Promise<number[]> {
  const [vector] = await generateEmbeddings([text], ctx);
  return vector;
}

/** pgvector literal for raw SQL: `${toVectorLiteral(v)}::vector`. */
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}
