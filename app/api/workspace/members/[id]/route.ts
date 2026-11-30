import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { assertWithinLimit } from "@/lib/billing/limits";
import {
  canManageMembers,
  countMemberManagers,
  deactivateMember,
  findWorkspaceMember,
  legacyRoleFor,
  reactivateMember,
  removeMembership,
  setMemberRole,
} from "@/lib/memberships";
import { authErrorStatus } from "../helpers";

export const dynamic = "force-dynamic";

const LAST_MANAGER_MESSAGE =
  "This is the last person who can manage members. Give someone else a role with \"Manage teams, members and roles\" first.";

const patchSchema = z
  .object({
    roleId: z.string().uuid("Pick a role").optional(),
    status: z.enum(["active", "deactivated"]).optional(),
  })
  .refine((v) => v.roleId !== undefined || v.status !== undefined, "Nothing to change");

/**
 * PATCH /api/workspace/members/:id  { roleId? , status? }
 * Changes a member's role in this workspace, or deactivates / reactivates them (ENT-09).
 * Needs teams:manage. Deactivating revokes their sessions in this workspace; when it is their only
 * workspace the whole account is deactivated and every sign-in is refused. Refuses to take member
 * management away from the last person who has it, and refuses to deactivate yourself.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const currentUser = await requirePermission(Permissions.TEAMS_MANAGE);
    const workspaceId = currentUser.workspaceId;

    const parsed = patchSchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid request", 400);

    const target = await findWorkspaceMember(workspaceId, id);
    if (!target) return errorResponse("Member not found", 404);
    const who = target.name || target.email;

    // ── Status ──
    if (parsed.data.status) {
      const next = parsed.data.status;
      if (next === target.status) return successResponse({ id: target.userId, status: next });
      if (next === "deactivated") {
        if (target.userId === currentUser.id) return errorResponse("You can't deactivate yourself. Ask another admin.", 400);
        if (canManageMembers(target) && (await countMemberManagers(workspaceId)) <= 1) {
          return errorResponse(LAST_MANAGER_MESSAGE, 409);
        }
        const { accountDeactivated } = await deactivateMember(workspaceId, target.userId);
        await logAudit({
          workspaceId,
          userId: currentUser.id,
          action: "member.deactivate",
          details: `Deactivated ${target.email}${accountDeactivated ? " (account signed out everywhere)" : ""}`,
          targetType: "user",
          targetId: target.userId,
          metadata: { accountDeactivated },
          request: req,
        });
        return successResponse({ id: target.userId, status: "deactivated", accountDeactivated });
      }
      await assertWithinLimit(workspaceId, "seats");
      await reactivateMember(workspaceId, target.userId);
      await logAudit({
        workspaceId,
        userId: currentUser.id,
        action: "member.reactivate",
        details: `Reactivated ${target.email}`,
        targetType: "user",
        targetId: target.userId,
        request: req,
      });
      return successResponse({ id: target.userId, status: "active" });
    }

    // ── Role ──
    const role = await prisma.workspaceRole.findFirst({
      where: { id: parsed.data.roleId!, workspaceId },
      select: { id: true, name: true, permissions: true },
    });
    if (!role) return errorResponse("That role does not exist in this workspace", 400);

    if (target.roleId === role.id) {
      return successResponse({ id: target.userId, roleId: role.id, roleName: role.name });
    }

    const losesManage =
      target.status === "active" &&
      canManageMembers(target) &&
      !canManageMembers({ role: legacyRoleFor(role.permissions), roleId: role.id, workspaceRole: role });
    if (losesManage && (await countMemberManagers(workspaceId)) <= 1) {
      return errorResponse(LAST_MANAGER_MESSAGE, 409);
    }

    await setMemberRole(workspaceId, target.userId, role);

    await logAudit({
      workspaceId,
      userId: currentUser.id,
      action: "member.role_change",
      details: `Changed ${who}'s role from ${target.workspaceRole?.name ?? target.role} to ${role.name}`,
      targetType: "user",
      targetId: target.userId,
      metadata: { fromRole: target.workspaceRole?.name ?? target.role, toRole: role.name },
      request: req,
    });

    return successResponse({ id: target.userId, roleId: role.id, roleName: role.name });
  } catch (error) {
    const known = authErrorStatus(error);
    if (known) return errorResponse(known.message, known.status);
    console.error("PATCH /api/workspace/members/[id] error:", (error as Error)?.message);
    return errorResponse("Internal Server Error", 500);
  }
}

/**
 * DELETE /api/workspace/members/:id
 * Takes a person out of this workspace. Needs teams:manage. Their other workspaces are untouched;
 * when this was their only one, the account is deactivated (kept, so history stays attributable).
 * Refuses: removing yourself (use "Leave workspace"), removing the last person who can manage
 * members, and removing someone who still owns connected sources here.
 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const currentUser = await requirePermission(Permissions.TEAMS_MANAGE);
    const workspaceId = currentUser.workspaceId;

    if (id === currentUser.id) {
      return errorResponse("You can't remove yourself. Ask another admin to remove you.", 400);
    }

    const target = await findWorkspaceMember(workspaceId, id);
    if (!target) return errorResponse("Member not found", 404);

    if (target.status === "active" && canManageMembers(target) && (await countMemberManagers(workspaceId)) <= 1) {
      return errorResponse(LAST_MANAGER_MESSAGE, 409);
    }

    const sourceCount = await prisma.source.count({ where: { userId: target.userId, workspaceId } });
    if (sourceCount > 0) {
      return errorResponse(
        `${target.name || target.email} connected ${sourceCount} source${sourceCount === 1 ? "" : "s"}. Disconnect ${sourceCount === 1 ? "it" : "them"} on the Sources page first, then remove this member.`,
        409
      );
    }

    const { accountDeactivated } = await removeMembership(workspaceId, target.userId);

    await logAudit({
      workspaceId,
      userId: currentUser.id,
      action: "member.remove",
      details: `Removed ${target.email} from the workspace`,
      targetType: "user",
      targetId: target.userId,
      metadata: { role: target.workspaceRole?.name ?? target.role, accountDeactivated },
      request: req,
    });

    return successResponse({ removed: true, accountDeactivated });
  } catch (error) {
    const known = authErrorStatus(error);
    if (known) return errorResponse(known.message, known.status);
    console.error("DELETE /api/workspace/members/[id] error:", (error as Error)?.message);
    return errorResponse("Internal Server Error", 500);
  }
}
