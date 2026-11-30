import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { Permissions } from "@/lib/rbac";
import { writeAuditLog } from "@/app/api/workspace/members/helpers";

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; memberId: string }> }
) {
  try {
    const { id, memberId } = await params;
    const { workspaceId, id: userId } = await requirePermission(Permissions.TEAMS_MANAGE);

    // Verify team belongs to workspace
    const team = await prisma.team.findFirst({
      where: {
        id,
        workspaceId,
      },
      include: {
        users: { select: { id: true, email: true } },
      },
    });

    if (!team) {
      return errorResponse("Team not found", 404);
    }

    // Check if user is in team
    const isMember = team.users.some(u => u.id === memberId);
    if (!isMember) {
      return errorResponse("User is not a member of this team", 400);
    }

    // Disconnect user from team
    await prisma.team.update({
      where: { id },
      data: {
        users: {
          disconnect: { id: memberId },
        },
        // Keep the stored count in step with the real list of users.
        members: team.users.length - 1,
      },
    });

    await writeAuditLog(workspaceId, userId, "team_member_removed", {
      teamId: id,
      teamName: team.name,
      memberEmail: team.users.find(u => u.id === memberId)?.email,
    }, { targetType: "team", targetId: id, request });

    return successResponse({ removed: true });
  } catch (error) {
    console.error("DELETE /api/teams/[id]/members/[memberId] error:", error);
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") {
      return errorResponse("Forbidden", 403);
    }
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    return errorResponse("Internal server error", 500);
  }
}
