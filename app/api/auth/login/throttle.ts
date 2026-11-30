/**
 * Brute-force protection for password sign-in (used by ./route.ts).
 *
 * Three independent guards, all counting failures only, so normal sign-ins are never limited:
 * - per IP + email: MAX_FAILS_PER_IP_EMAIL failures per window (rate_limits table),
 * - per IP: MAX_FAILS_PER_IP failures per window (password spraying across accounts),
 * - per account: LOCK_AFTER_FAILURES consecutive failures lock it (users.locked_until),
 *   15 minutes the first time, doubling each further time, at most 24 hours.
 *   A successful sign-in or a password reset clears the count.
 */
import { prisma } from "@/lib/db";

export const LOGIN_WINDOW_SEC = 15 * 60;
export const MAX_FAILS_PER_IP_EMAIL = 5;
export const MAX_FAILS_PER_IP = 30;
export const LOCK_AFTER_FAILURES = 5;
const BASE_LOCK_MS = 15 * 60 * 1000;
const MAX_LOCK_MS = 24 * 60 * 60 * 1000;

export const TOO_MANY_ATTEMPTS = "Too many sign-in attempts. Wait 15 minutes and try again, or reset your password.";

/** Lock length after `failedCount` consecutive failures (0 below the threshold). */
export function lockDurationMs(failedCount: number): number {
  if (failedCount < LOCK_AFTER_FAILURES) return 0;
  const step = Math.floor(failedCount / LOCK_AFTER_FAILURES) - 1;
  return Math.min(MAX_LOCK_MS, BASE_LOCK_MS * 2 ** step);
}

/** Counts a failed password for the account and locks it at every LOCK_AFTER_FAILURES-th failure in a row. */
export async function recordLoginFailure(userId: string): Promise<{ failedLoginCount: number; lockedUntil: Date | null }> {
  const updated = await prisma.user.update({
    where: { id: userId },
    data: { failedLoginCount: { increment: 1 } },
    select: { failedLoginCount: true },
  });
  const lockMs =
    updated.failedLoginCount % LOCK_AFTER_FAILURES === 0 ? lockDurationMs(updated.failedLoginCount) : 0;
  if (lockMs <= 0) return { failedLoginCount: updated.failedLoginCount, lockedUntil: null };
  const lockedUntil = new Date(Date.now() + lockMs);
  await prisma.user.update({ where: { id: userId }, data: { lockedUntil } });
  return { failedLoginCount: updated.failedLoginCount, lockedUntil };
}
