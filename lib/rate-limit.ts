/**
 * Fixed-window rate limiting backed by Postgres (the `rate_limits` table,
 * Prisma model RateLimitBucket). Works on serverless: every instance shares the
 * same counters, and one atomic upsert per call does the counting.
 *
 *   const rl = await rateLimit({ key: `forgot:ip:${ip}`, limit: 5, windowSec: 900 });
 *   if (!rl.success) return errorResponse("Too many requests", 429);
 *
 * Keys are free-form; prefix them with the route and dimension (ip, email, user).
 * Emails in keys are lower-cased and hashed so the table never holds addresses.
 *
 * If the database call itself fails the limiter lets the request through and
 * logs it: the database is also where users and sessions live, so the request
 * will fail on its own if the database is really down.
 */
import { createHash } from "crypto";
import { prisma } from "@/lib/db";

export interface RateLimitOptions {
  /** Bucket name, e.g. `login:ip:1.2.3.4`. */
  key: string;
  /** Allowed hits per window. */
  limit: number;
  /** Window length in seconds. */
  windowSec: number;
  /** How much this call counts (default 1). */
  cost?: number;
}

export interface RateLimitResult {
  success: boolean;
  remaining: number;
  /** Seconds until the window resets (0 when unknown). */
  retryAfterSec: number;
}

const MAX_KEY_LENGTH = 200;

function normalizeKey(key: string): string {
  return key.length > MAX_KEY_LENGTH ? `h:${sha256(key)}` : key;
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Stable, non-reversible key part for an email address. */
export function emailKey(email: string): string {
  return sha256(email.trim().toLowerCase()).slice(0, 32);
}

/**
 * The caller's IP. On Vercel `x-forwarded-for` is set by the platform and its first
 * entry is the client. Falls back to x-real-ip, then "unknown".
 */
export function clientIp(headers: Headers): string {
  const fwd = headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  const real = headers.get("x-real-ip")?.trim();
  return real ? real.slice(0, 64) : "unknown";
}

let lastSweep = 0;
/** Deletes long-expired buckets now and then so the table stays small. */
async function sweepExpired() {
  const now = Date.now();
  if (now - lastSweep < 10 * 60 * 1000) return;
  lastSweep = now;
  try {
    await prisma.$executeRaw`DELETE FROM rate_limits WHERE reset_at < (now() AT TIME ZONE 'UTC') - interval '1 day'`;
  } catch {
    // Best effort only.
  }
}

/**
 * Counts one hit (or `cost` hits) against `key` and says whether the caller is
 * still within `limit` for the current window.
 */
export async function rateLimit(options: RateLimitOptions): Promise<RateLimitResult>;
/** @deprecated Use rateLimit({ key, limit, windowSec }). Kept for older callers. */
export async function rateLimit(identifier: string, limit: number, windowSecs: number): Promise<RateLimitResult>;
export async function rateLimit(
  a: RateLimitOptions | string,
  limitArg?: number,
  windowArg?: number
): Promise<RateLimitResult> {
  const opts: RateLimitOptions =
    typeof a === "string" ? { key: a, limit: limitArg ?? 0, windowSec: windowArg ?? 60 } : a;
  const key = normalizeKey(opts.key);
  const cost = Math.max(1, Math.floor(opts.cost ?? 1));
  const windowSec = Math.max(1, Math.floor(opts.windowSec));

  try {
    // Prisma stores DateTime as UTC in `timestamp without time zone`, so compare
    // against now() in UTC. A bucket whose window has passed starts over.
    const rows = await prisma.$queryRaw<{ count: number; retry_after: number }[]>`
      INSERT INTO rate_limits (key, count, reset_at)
      VALUES (${key}, ${cost}, (now() AT TIME ZONE 'UTC') + make_interval(secs => ${windowSec}))
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN rate_limits.reset_at <= (now() AT TIME ZONE 'UTC')
                     THEN EXCLUDED.count ELSE rate_limits.count + EXCLUDED.count END,
        reset_at = CASE WHEN rate_limits.reset_at <= (now() AT TIME ZONE 'UTC')
                        THEN EXCLUDED.reset_at ELSE rate_limits.reset_at END
      RETURNING count,
        GREATEST(0, CEIL(EXTRACT(EPOCH FROM (reset_at - (now() AT TIME ZONE 'UTC')))))::int AS retry_after`;
    void sweepExpired();
    const count = Number(rows[0]?.count ?? 0);
    return {
      success: count <= opts.limit,
      remaining: Math.max(0, opts.limit - count),
      retryAfterSec: Number(rows[0]?.retry_after ?? 0),
    };
  } catch (err) {
    console.error("[rate-limit] counter update failed; allowing the request:", (err as Error)?.message);
    return { success: true, remaining: opts.limit, retryAfterSec: 0 };
  }
}

/** Reads a bucket without counting a hit: is `key` already at or over `limit`? */
export async function checkRateLimit({ key, limit }: { key: string; limit: number }): Promise<RateLimitResult> {
  try {
    const rows = await prisma.$queryRaw<{ count: number; retry_after: number }[]>`
      SELECT count,
        GREATEST(0, CEIL(EXTRACT(EPOCH FROM (reset_at - (now() AT TIME ZONE 'UTC')))))::int AS retry_after
      FROM rate_limits
      WHERE key = ${normalizeKey(key)} AND reset_at > (now() AT TIME ZONE 'UTC')`;
    const count = Number(rows[0]?.count ?? 0);
    return {
      success: count < limit,
      remaining: Math.max(0, limit - count),
      retryAfterSec: Number(rows[0]?.retry_after ?? 0),
    };
  } catch (err) {
    console.error("[rate-limit] counter read failed; allowing the request:", (err as Error)?.message);
    return { success: true, remaining: limit, retryAfterSec: 0 };
  }
}

/** Clears a bucket, e.g. the failed-login counter after a successful sign-in. */
export async function resetRateLimit(key: string): Promise<void> {
  try {
    await prisma.rateLimitBucket.deleteMany({ where: { key: normalizeKey(key) } });
  } catch {
    // Best effort only.
  }
}
