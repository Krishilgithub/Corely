import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { Permissions } from "@/lib/rbac";
import { activeMemberWhere, writeAuditLog } from "@/app/api/workspace/members/helpers";

const addSchema = z.object({
  userIds: z.array(z.string().uuid()).min(1, "Pick at least one person").max(100),
});

/**
 * POST /api/teams/:id/members  { userIds: string[] }
 * Adds existing workspace members to a team. Needs teams:manage.
 * Every person must be an active member of the caller's workspace (Membership, not users.workspace_id).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const user = await requirePermission(Permissions.TEAMS_MANAGE);

    const parsed = addSchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) {
      return errorResponse(parsed.error.issues[0]?.message || "Invalid request", 400);
    }

    const team = await prisma.team.findFirst({
      where: { id, workspaceId: user.workspaceId },
      include: { users: { select: { id: true } } },
    });
    if (!team) {
      return errorResponse("Team not found", 404);
    }

    const requested = Array.from(new Set(parsed.data.userIds));
    const people = await prisma.user.findMany({
      where: { AND: [{ id: { in: requested } }, activeMemberWhere(user.workspaceId)] },
      select: { id: true, email: true },
    });
    if (people.length !== requested.length) {
      return errorResponse("Some of those people are not in this workspace", 400);
    }

    const existing = new Set(team.users.map((u) => u.id));
    const toAdd = people.filter((p) => !existing.has(p.id));

    if (toAdd.length > 0) {
      await prisma.team.update({
        where: { id },
        data: {
          users: { connect: toAdd.map((p) => ({ id: p.id })) },
          // Keep the stored count in step with the real list of users.
          members: existing.size + toAdd.length,
        },
      });

      await writeAuditLog(user.workspaceId, user.id, "team_members_added", {
        teamId: id,
        teamName: team.name,
        memberEmails: toAdd.map((p) => p.email),
      }, { targetType: "team", targetId: id, request });
    }

    return successResponse({ added: toAdd.length });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") {
      return errorResponse("Forbidden", 403);
    }
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("POST /api/teams/[id]/members error:", error);
    return errorResponse("Internal server error", 500);
  }
}
