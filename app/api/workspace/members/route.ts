import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { authErrorStatus, canManageMembers } from "./helpers";

export const dynamic = "force-dynamic";

/**
 * GET /api/workspace/members
 * Everyone in the caller's workspace, with their workspace role.
 * Needs teams:manage. Only safe fields are returned.
 */
export async function GET() {
  try {
    const currentUser = await requirePermission(Permissions.TEAMS_MANAGE);

    const users = await prisma.user.findMany({
      where: { workspaceId: currentUser.workspaceId },
      select: {
        id: true,
        name: true,
        email: true,
        avatarUrl: true,
        role: true,
        roleId: true,
        createdAt: true,
        workspaceRole: { select: { id: true, name: true, permissions: true } },
      },
      orderBy: { createdAt: "asc" },
    });

    const members = users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      avatarUrl: u.avatarUrl,
      roleId: u.workspaceRole?.id ?? null,
      roleName: u.workspaceRole?.name ?? (u.role === "admin" ? "Admin" : "Member"),
      canManageMembers: canManageMembers(u),
      joinedAt: u.createdAt.toISOString(),
      isCurrentUser: u.id === currentUser.id,
    }));

    return successResponse({ members });
  } catch (error) {
    const known = authErrorStatus(error);
    if (known) return errorResponse(known.message, known.status);
    console.error("GET /api/workspace/members error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
