import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import {
  authErrorStatus,
  canManageMembers,
  countMemberManagers,
  legacyRoleFor,
  writeAuditLog,
} from "../helpers";

export const dynamic = "force-dynamic";

const LAST_MANAGER_MESSAGE =
  "This is the last person who can manage members. Give someone else a role with \"Manage teams, members and roles\" first.";

const patchSchema = z.object({
  roleId: z.string().uuid("Pick a role"),
});

/** Loads a user only if they are in the caller's workspace. */
function findMember(id: string, workspaceId: string) {
  return prisma.user.findFirst({
    where: { id, workspaceId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      roleId: true,
      workspaceRole: { select: { id: true, name: true, permissions: true } },
    },
  });
}

/**
 * PATCH /api/workspace/members/:id  { roleId }
 * Changes a member's workspace role. Needs teams:manage.
 * Refuses to take member management away from the last person who has it.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const currentUser = await requirePermission(Permissions.TEAMS_MANAGE);
    const workspaceId = currentUser.workspaceId;

    const parsed = patchSchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid request", 400);

    const target = await findMember(id, workspaceId);
    if (!target) return errorResponse("Member not found", 404);

    const role = await prisma.workspaceRole.findFirst({
      where: { id: parsed.data.roleId, workspaceId },
      select: { id: true, name: true, permissions: true },
    });
    if (!role) return errorResponse("That role does not exist in this workspace", 400);

    if (target.roleId === role.id) {
      return successResponse({ id: target.id, roleId: role.id, roleName: role.name });
    }

    const losesManage =
      canManageMembers(target) &&
      !canManageMembers({ role: legacyRoleFor(role.permissions), roleId: role.id, workspaceRole: role });
    if (losesManage && (await countMemberManagers(workspaceId)) <= 1) {
      return errorResponse(LAST_MANAGER_MESSAGE, 409);
    }

    await prisma.user.update({
      where: { id: target.id },
      data: { roleId: role.id, role: legacyRoleFor(role.permissions) },
    });

    await writeAuditLog(workspaceId, currentUser.id, "member_role_changed", {
      memberId: target.id,
      memberEmail: target.email,
      fromRole: target.workspaceRole?.name ?? target.role,
      toRole: role.name,
    });

    return successResponse({ id: target.id, roleId: role.id, roleName: role.name });
  } catch (error) {
    const known = authErrorStatus(error);
    if (known) return errorResponse(known.message, known.status);
    console.error("PATCH /api/workspace/members/[id] error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}

/**
 * DELETE /api/workspace/members/:id
 * Removes a person from the workspace (deletes their account). Needs teams:manage.
 * Refuses: removing yourself, removing the last person who can manage members,
 * and removing someone who still owns connected sources (their sign-in tokens
 * would otherwise be left behind).
 */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const currentUser = await requirePermission(Permissions.TEAMS_MANAGE);
    const workspaceId = currentUser.workspaceId;

    if (id === currentUser.id) {
      return errorResponse("You can't remove yourself. Ask another admin to remove you.", 400);
    }

    const target = await findMember(id, workspaceId);
    if (!target) return errorResponse("Member not found", 404);

    if (canManageMembers(target) && (await countMemberManagers(workspaceId)) <= 1) {
      return errorResponse(LAST_MANAGER_MESSAGE, 409);
    }

    const sourceCount = await prisma.source.count({ where: { userId: target.id } });
    if (sourceCount > 0) {
      return errorResponse(
        `${target.name || target.email} connected ${sourceCount} source${sourceCount === 1 ? "" : "s"}. Disconnect ${sourceCount === 1 ? "it" : "them"} on the Sources page first, then remove this member.`,
        409
      );
    }

    await prisma.user.delete({ where: { id: target.id } });

    await writeAuditLog(workspaceId, currentUser.id, "member_removed", {
      memberId: target.id,
      memberEmail: target.email,
      role: target.workspaceRole?.name ?? target.role,
    });

    return successResponse({ removed: true });
  } catch (error) {
    const known = authErrorStatus(error);
    if (known) return errorResponse(known.message, known.status);
    console.error("DELETE /api/workspace/members/[id] error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
