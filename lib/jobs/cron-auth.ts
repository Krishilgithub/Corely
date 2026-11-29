import { timingSafeEqual } from "node:crypto";

export type CronAuthResult = { ok: true } | { ok: false; status: 401 | 503; message: string };

/**
 * Runners prove themselves with `Authorization: Bearer ${CRON_SECRET}` (what Vercel Cron sends when
 * CRON_SECRET is set; pg_cron sends it from a Vault secret). Without CRON_SECRET the endpoint is off.
 */
export function checkCronAuth(authorization: string | null, secret = process.env.CRON_SECRET): CronAuthResult {
  if (!secret || secret.trim().length < 16) {
    return { ok: false, status: 503, message: "CRON_SECRET is not configured (min 16 characters)." };
  }
  const expected = Buffer.from(`Bearer ${secret.trim()}`);
  const given = Buffer.from(authorization?.trim() ?? "");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, status: 401, message: "Unauthorized" };
  }
  return { ok: true };
}
