/**
 * GET /api/context-stats — the counts in Ask Noviant's "Context" card, from the caller's
 * point of view: sources they can read, conversations they can open, memories they can see.
 */
import { auth } from "@/lib/auth-server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getVisibleSourceIds } from "@/lib/source-access";
import { chatReadWhere } from "@/lib/chat-access";
import { activeMemberWhere } from "@/app/api/workspace/members/helpers";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { user } = await auth();
    const workspaceId = user.workspaceId;
    const visible = await getVisibleSourceIds(user);

    const [peopleCount, sessionsCount, memoriesCount] = await Promise.all([
      // Active members of this workspace (memberships), not everyone whose home it is.
      prisma.user.count({ where: activeMemberWhere(workspaceId) }),
      prisma.chatSession.count({ where: chatReadWhere(user) }),
      prisma.orgMemory.count({
        where: { workspaceId, OR: [{ sourceDocumentId: null }, { sourceDocument: { sourceId: { in: visible } } }] },
      }),
    ]);

    return successResponse({
      people: peopleCount,
      sources: visible.length,
      sessions: sessionsCount,
      memories: memoriesCount,
    });
  } catch (error) {
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) {
      return errorResponse("Unauthorized", 401);
    }
    console.error("Context stats error:", error);
    return errorResponse("Failed to fetch context stats", 500);
  }
}
