import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { generateDynamicInsights } from "@/lib/insights-generator";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export async function GET() {
  try {
    const currentUser = await requirePermission(Permissions.INSIGHTS_READ);
    const workspaceId = currentUser.workspaceId;

    // Rule-based workspace signals, rebuilt from real rows on every request.
    const insights = await generateDynamicInsights(workspaceId);

    // Real 6-week timeline: running totals of indexed documents and of chats
    // started, counted up to each weekly point. No padding is added.
    const now = Date.now();
    const points = Array.from({ length: 6 }, (_, i) => new Date(now - (5 - i) * WEEK_MS));
    const timeline = await Promise.all(
      points.map(async (pointDate) => {
        const [documents, chats] = await Promise.all([
          prisma.document.count({ where: { workspaceId, indexedAt: { lte: pointDate } } }),
          prisma.chatSession.count({ where: { workspaceId, createdAt: { lte: pointDate } } }),
        ]);
        return {
          date: pointDate.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
          documents,
          chats,
        };
      })
    );

    return successResponse({ insights, timeline, checkedAt: new Date(now).toISOString() });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("GET /api/insights error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
