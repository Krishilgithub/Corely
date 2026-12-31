import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { authFailure } from "@/lib/compliance/http";
import { workspaceQuality } from "@/lib/answer-metrics";

export const dynamic = "force-dynamic";

const WINDOWS = [7, 30, 90] as const;

/**
 * GET /api/answer-quality?days=7|30|90 (settings:manage)
 * How Ask Noviant's answers did in the caller's workspace (Settings → Answer quality): answers,
 * no-answer and citation rates, latency percentiles, prompt cache hit rate, and helpful vs not helpful
 * ratings next to the retrieval scores of those answers. Numbers only: no question or answer text.
 * `available: false` until the answer_metrics table exists in this database.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await requirePermission(Permissions.SETTINGS_MANAGE);
    const asked = Number(new URL(req.url).searchParams.get("days"));
    const days = (WINDOWS as readonly number[]).includes(asked) ? asked : 30;
    return successResponse({ days, ...(await workspaceQuality(user.workspaceId, days)) });
  } catch (error) {
    const auth = authFailure(error);
    if (auth) return auth;
    console.error("GET /api/answer-quality error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
