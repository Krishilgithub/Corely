import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { hasPermission, isKnownPermission, Permissions } from "@/lib/rbac";
import { canManageMembers, countMemberManagers, legacyRoleFor, listWorkspaceMembers } from "@/lib/memberships";
import { authErrorStatus } from "@/app/api/workspace/members/helpers";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  name: z.string().trim().min(1, "Role name is required").max(60).optional(),
  permissions: z.array(z.string()).min(1, "Pick at least one permission for the role").max(50).optional(),
});

/** The role, only if it belongs to the caller's workspace. */
function findRole(id: string, workspaceId: string) {
  return /^[0-9a-f-]{36}$/i.test(id) ? prisma.workspaceRole.findFirst({ where: { id, workspaceId } }) : null;
}

/**
 * PATCH /api/teams/roles/:id { name?, permissions? } — edits a role (ENT-09). Needs teams:manage.
 * Refuses a change that would leave nobody able to manage members.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const user = await requirePermission(Permissions.TEAMS_MANAGE);
    const role = await findRole(id, user.workspaceId);
    if (!role) return errorResponse("Role not found", 404);
    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid request", 400);
    const { name, permissions } = parsed.data;

    if (permissions && !permissions.every(isKnownPermission)) return errorResponse("Unknown permission in the list", 400);
    if (name && name.toLowerCase() !== role.name.toLowerCase()) {
      const dup = await prisma.workspaceRole.findFirst({
        where: { workspaceId: user.workspaceId, name: { equals: name, mode: "insensitive" }, NOT: { id } },
        select: { id: true },
      });
      if (dup) return errorResponse("A role with this name already exists", 409);
    }

    const nextPerms = permissions ? Array.from(new Set(permissions)) : null;
    if (nextPerms && !hasPermission(nextPerms, Permissions.TEAMS_MANAGE) && !hasPermission(nextPerms, Permissions.MEMBERS_MANAGE)) {
      // Would everyone who can manage members lose it?
      const members = (await listWorkspaceMembers(user.workspaceId)).filter((m) => m.status === "active");
      const remaining = members.filter((m) => m.roleId !== id && canManageMembers(m)).length;
      const losing = members.some((m) => m.roleId === id && canManageMembers(m));
      if (losing && remaining === 0) {
        return errorResponse("Nobody else could manage members after this change. Keep \"Manage teams, members and roles\" on this role, or give it to another role first.", 409);
      }
    }

    const updated = await prisma.workspaceRole.update({
      where: { id },
      data: { ...(name ? { name } : {}), ...(nextPerms ? { permissions: nextPerms } : {}) },
    });
    if (nextPerms) {
      // Keep the legacy users.role column in step for people whose home role this is.
      await prisma.user.updateMany({ where: { roleId: id, workspaceId: user.workspaceId }, data: { role: legacyRoleFor(nextPerms) } });
    }
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "role.update",
      details: `Edited the role "${role.name}"${name && name !== role.name ? ` (renamed to "${name}")` : ""}`,
      targetType: "role",
      targetId: id,
      metadata: { from: role.permissions, to: nextPerms ?? role.permissions },
      request: req,
    });
    return successResponse(updated);
  } catch (error) {
    const known = authErrorStatus(error);
    if (known) return errorResponse(known.message, known.status);
    console.error("PATCH /api/teams/roles/[id] error:", (error as Error)?.message);
    return errorResponse("Internal Server Error", 500);
  }
}

/**
 * DELETE /api/teams/roles/:id — deletes a role nobody holds (ENT-09). Needs teams:manage.
 * Refuses while anyone (active or deactivated) has it, or while an SSO connection uses it as the
 * default role for new people.
 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const user = await requirePermission(Permissions.TEAMS_MANAGE);
    const role = await findRole(id, user.workspaceId);
    if (!role) return errorResponse("Role not found", 404);
    const holders = (await listWorkspaceMembers(user.workspaceId)).filter((m) => m.roleId === id).length;
    if (holders > 0) {
      return errorResponse(`${holders} ${holders === 1 ? "person has" : "people have"} this role. Give them another role first.`, 409);
    }
    const sso = await prisma.ssoConnection.count({ where: { workspaceId: user.workspaceId, defaultRoleId: id } });
    if (sso > 0) return errorResponse("Single sign-on gives new people this role. Pick another default role in Settings → Single sign-on first.", 409);
    if ((await countMemberManagers(user.workspaceId)) === 0) return errorResponse("Nobody can manage members right now.", 409);
    await prisma.workspaceRole.delete({ where: { id } });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "role.delete",
      details: `Deleted the role "${role.name}"`,
      targetType: "role",
      targetId: id,
      request: req,
    });
    return successResponse({ deleted: true });
  } catch (error) {
    const known = authErrorStatus(error);
    if (known) return errorResponse(known.message, known.status);
    console.error("DELETE /api/teams/roles/[id] error:", (error as Error)?.message);
    return errorResponse("Internal Server Error", 500);
  }
}
