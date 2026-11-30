import { prisma } from "@/lib/db";
import { userInWorkspace } from "@/lib/session";
import { hasPermission, type Permission } from "@/lib/rbac";
import type { ActionActor } from "./types";

/**
 * Load a user as a member of `workspaceId` (their role there), for running an action as them in a
 * background job. Null when they are no longer an active member, so a workflow whose owner left
 * stops acting with their access.
 */
export async function loadActor(workspaceId: string, userId: string | null | undefined): Promise<ActionActor | null> {
  if (!userId) return null;
  const user = await prisma.user.findUnique({ where: { id: userId }, include: { workspace: true, workspaceRole: true } });
  if (!user || user.status === "deactivated") return null;
  const member = await userInWorkspace(user, workspaceId);
  if (!member) return null;
  return toActor(member);
}

/** The fields an action needs from a session user (auth() / requirePermission()). */
export function toActor(user: {
  id: string;
  workspaceId: string;
  email: string;
  name: string | null;
  roleId: string | null;
  workspaceRole: { permissions: unknown } | null;
}): ActionActor {
  return {
    id: user.id,
    workspaceId: user.workspaceId,
    email: user.email,
    name: user.name,
    roleId: user.roleId,
    workspaceRole: user.workspaceRole ? { permissions: user.workspaceRole.permissions } : null,
  };
}

export function actorCan(actor: ActionActor, permission: Permission): boolean {
  return hasPermission(actor.workspaceRole?.permissions, permission);
}
