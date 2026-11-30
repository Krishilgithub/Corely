import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { hasAnthropicKey } from "@/lib/anthropic";
import { queueInsights } from "@/lib/jobs/register/memory-insights";
import { logAudit } from "@/lib/audit";
import { insightRouteError } from "../_errors";

export const dynamic = "force-dynamic";

/**
 * POST /api/insights/generate — queue a content-insights run for the workspace now (insights:write).
 * Deduplicated: at most one pending run per workspace. The page polls GET /api/insights/content.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.INSIGHTS_WRITE);
    if (!hasAnthropicKey()) return errorResponse("Insights need ANTHROPIC_API_KEY on the server. Ask your administrator to set it.", 503);
    const job = await queueInsights(user.workspaceId, 0);
    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "insight.generate", targetType: "workspace", targetId: user.workspaceId, details: JSON.stringify({ deduped: job.deduped }), request });
    return successResponse({ queued: true, jobId: job.id, alreadyQueued: job.deduped }, 202);
  } catch (error) {
    return insightRouteError(error, "POST /api/insights/generate");
  }
}
