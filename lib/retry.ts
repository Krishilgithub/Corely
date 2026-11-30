/**
 * Retry with exponential backoff and jitter, honouring Retry-After (CON-15).
 *
 * The one retry policy for provider calls (OpenAI embeddings, Slack, GitHub, Drive, Linear, Notion…):
 *
 *   const data = await withRetry(() => client.call(), { retries: 4 });
 *   const res = await fetchWithRetry(url, init);   // retries 429/5xx and network errors
 *
 * Defaults: 4 retries (5 attempts), base 500 ms, max 30 s per wait, full jitter. A Retry-After
 * header (seconds or HTTP date) or `retryAfterMs` on the error wins over the computed backoff, up to
 * `maxRetryAfterMs` (60 s); a provider asking for a longer pause fails fast instead of tying up
 * the worker, and the job queue retries the whole job later.
 */

export interface RetryOptions {
  /** Retries after the first attempt (total attempts = retries + 1). Default 4. */
  retries?: number;
  /** First backoff step in ms. Default 500. */
  baseMs?: number;
  /** Cap for one computed backoff wait in ms. Default 30 000. */
  maxMs?: number;
  /** Longest Retry-After we are willing to sleep for. Default 60 000. */
  maxRetryAfterMs?: number;
  /** Whether this error is worth retrying. Default: isTransientError. */
  isRetryable?: (err: unknown, attempt: number) => boolean;
  /** Called before each wait (logging/metrics). Never log secrets from `err`. */
  onRetry?: (info: { err: unknown; attempt: number; delayMs: number }) => void;
  /** Stops waiting and rethrows when aborted. */
  signal?: AbortSignal;
  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** An HTTP failure carrying the status and, when the provider sent one, how long to wait. */
export class HttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;
  constructor(message: string, status: number, retryAfterMs: number | null = null) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const RETRYABLE_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "ENETUNREACH",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/** HTTP status from the common error shapes (fetch wrappers, OpenAI/Octokit/Notion/googleapis SDKs). */
export function errorStatus(err: unknown): number | null {
  const e = asRecord(err);
  if (!e) return null;
  for (const v of [e.status, e.statusCode, asRecord(e.response)?.status, e.code]) {
    if (typeof v === "number" && v >= 100 && v < 600) return v;
  }
  return null;
}

/** Parse a Retry-After header value (delta seconds or HTTP date) into ms. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed) * 1000);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - now);
}

function readHeader(headers: unknown, name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name);
  const rec = asRecord(headers);
  if (!rec) return null;
  const key = Object.keys(rec).find(k => k.toLowerCase() === name.toLowerCase());
  const v = key ? rec[key] : null;
  return typeof v === "string" ? v : Array.isArray(v) && typeof v[0] === "string" ? v[0] : null;
}

/** How long the provider asked us to wait, if it said so (Retry-After / retry-after-ms headers). */
export function retryAfterMs(err: unknown): number | null {
  const e = asRecord(err);
  if (!e) return null;
  if (typeof e.retryAfterMs === "number") return e.retryAfterMs;
  const headers = e.headers ?? asRecord(e.response)?.headers;
  const ms = readHeader(headers, "retry-after-ms");
  if (ms && /^\d+$/.test(ms)) return Number(ms);
  return parseRetryAfter(readHeader(headers, "retry-after"));
}

/** Rate limits, server errors, timeouts and dropped connections. Auth/validation errors are not. */
export function isTransientError(err: unknown): boolean {
  const status = errorStatus(err);
  if (status !== null) return RETRYABLE_STATUS.has(status);
  const e = asRecord(err);
  const code = typeof e?.code === "string" ? e.code : typeof asRecord(e?.cause)?.code === "string" ? (asRecord(e?.cause)!.code as string) : null;
  if (code && RETRYABLE_CODES.has(code)) return true;
  const name = typeof e?.name === "string" ? e.name : "";
  if (name === "APIConnectionError" || name === "APIConnectionTimeoutError" || name === "FetchError") return true;
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return /\b(429|50[0234])\b|rate.?limit|timed? ?out|fetch failed|socket hang up|ECONNRESET|ETIMEDOUT/i.test(message);
}

/**
 * Requests that create something (POST/PATCH) are not safe to repeat after a 500 or a dropped
 * response: the provider may already have created the ticket or note. For those we retry only when
 * the provider says it did not act (429 slow down, 503 unavailable) or the connection never opened.
 */
const WRITE_RETRYABLE_STATUS = new Set([429, 503]);
const NOT_SENT_CODES = new Set(["ECONNREFUSED", "EAI_AGAIN", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

export function isNonIdempotentMethod(method?: string | null): boolean {
  const m = (method ?? "GET").toUpperCase();
  return m === "POST" || m === "PATCH";
}

/** isTransientError for writes: only errors that prove the request was not acted on. */
export function isRetryableWriteError(err: unknown): boolean {
  const status = errorStatus(err);
  if (status !== null) return WRITE_RETRYABLE_STATUS.has(status);
  const e = asRecord(err);
  const code = typeof e?.code === "string" ? e.code : typeof asRecord(e?.cause)?.code === "string" ? (asRecord(e?.cause)!.code as string) : null;
  return !!code && NOT_SENT_CODES.has(code);
}

/**
 * The retry check for one request. `readOnly` marks POSTs that only read (search endpoints);
 * `idempotencyKey` marks writes the provider de-duplicates. Both make every transient error retryable.
 */
export function retryPolicyFor(
  method?: string | null,
  opts: { readOnly?: boolean; idempotencyKey?: boolean } = {}
): (err: unknown) => boolean {
  if (!isNonIdempotentMethod(method) || opts.readOnly || opts.idempotencyKey) return isTransientError;
  return isRetryableWriteError;
}

/** Exponential backoff with full jitter: random in [0, min(maxMs, baseMs * 2^attempt)]. */
export function backoffDelay(attempt: number, baseMs = 500, maxMs = 30_000, random: () => number = Math.random): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
  return Math.round(random() * ceiling);
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("Aborted"));
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason ?? new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export async function withRetry<T>(fn: (attempt: number) => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const retries = options.retries ?? 4;
  const baseMs = options.baseMs ?? 500;
  const maxMs = options.maxMs ?? 30_000;
  const maxRetryAfterMs = options.maxRetryAfterMs ?? 60_000;
  const isRetryable = options.isRetryable ?? ((err: unknown) => isTransientError(err));
  const sleep = options.sleep ?? ((ms: number) => defaultSleep(ms, options.signal));

  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= retries || options.signal?.aborted || !isRetryable(err, attempt)) throw err;
      const asked = retryAfterMs(err);
      if (asked !== null && asked > maxRetryAfterMs) throw err;
      const delayMs = asked !== null ? Math.max(asked, 0) : backoffDelay(attempt, baseMs, maxMs);
      options.onRetry?.({ err, attempt, delayMs });
      await sleep(delayMs);
    }
  }
}

/**
 * fetch() that retries 429/5xx responses and network errors (honouring Retry-After) and returns
 * the final Response. Non-retryable statuses (401, 404…) are returned as-is for the caller to handle.
 * A body passed in `init` must be re-sendable (string/URLSearchParams), not a stream.
 */
export async function fetchWithRetry(
  input: string | URL,
  init?: RequestInit,
  options: RetryOptions = {}
): Promise<Response> {
  let last: Response | null = null;
  try {
    return await withRetry(async () => {
      const res = await fetch(input, init);
      if (RETRYABLE_STATUS.has(res.status)) {
        last = res;
        // Drain so the connection can be reused.
        await res.body?.cancel().catch(() => undefined);
        throw new HttpError(`HTTP ${res.status}`, res.status, parseRetryAfter(res.headers.get("retry-after")));
      }
      return res;
    }, { isRetryable: retryPolicyFor(init?.method), ...options });
  } catch (err) {
    // Out of retries on an HTTP status: hand back a Response so callers keep one code path.
    if (err instanceof HttpError && last) {
      return new Response(null, { status: err.status, headers: (last as Response).headers });
    }
    throw err;
  }
}
