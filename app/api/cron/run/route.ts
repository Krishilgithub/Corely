/**
 * GET|POST /api/cron/run — the job runner for Vercel Cron and Supabase pg_cron (CON-04).
 * Needs `Authorization: Bearer ${CRON_SECRET}`. Runs the scheduler tick, then due jobs for about
 * 50 seconds. Not user-facing: no session, no workspace; it only processes the queue.
 */
import { NextRequest } from "next/server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { checkCronAuth } from "@/lib/jobs/cron-auth";
import { runCron, defaultWorkerId } from "@/lib/jobs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// A job that starts inside the budget runs to completion, so allow headroom past it.
export const maxDuration = 300;

const BUDGET_MS = 50_000;

async function handle(request: NextRequest) {
  const authResult = checkCronAuth(request.headers.get("authorization"));
  if (!authResult.ok) return errorResponse(authResult.message, authResult.status);

  try {
    const result = await runCron({ budgetMs: BUDGET_MS, workerId: defaultWorkerId("cron") });
    return successResponse(result);
  } catch (error) {
    console.error("[Cron] Run failed:", error instanceof Error ? error.message : error);
    return errorResponse("Job run failed", 500);
  }
}

export const GET = handle;
export const POST = handle;
