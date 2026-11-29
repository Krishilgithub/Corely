/**
 * GET /api/health: liveness and database connectivity for uptime monitors and
 * load balancers. Public on purpose (no auth), so it returns no secrets, no
 * hostnames and no error details: only status, version and latency.
 *
 * 200 { data: { status: "ok", checks, version, commit } } when the database answers;
 * 503 "Database unreachable" otherwise.
 */
import { successResponse, errorResponse } from "@/lib/api-response";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { version as packageVersion } from "@/package.json";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const DB_TIMEOUT_MS = 3000;
const startedAt = Date.now();

async function checkDatabase(): Promise<{ ok: boolean; latencyMs: number }> {
  const start = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`database check timed out after ${DB_TIMEOUT_MS}ms`)), DB_TIMEOUT_MS);
      }),
    ]);
    return { ok: true, latencyMs: Math.round(performance.now() - start) };
  } catch (error) {
    logger.error("health check: database unreachable", { route: "/api/health", error });
    return { ok: false, latencyMs: Math.round(performance.now() - start) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function GET() {
  const db = await checkDatabase();
  const res = db.ok
    ? successResponse({
        status: "ok",
        checks: { database: db },
        version: packageVersion,
        commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
        environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development",
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        time: new Date().toISOString(),
      })
    : errorResponse("Database unreachable", 503);
  res.headers.set("Cache-Control", "no-store");
  return res;
}
