import { prisma } from "@/lib/db";
import { hasAllPermissions, hasPermission, Permissions } from "@/lib/rbac";

/** The user fields the member admin routes need to reason about roles. */
type MemberLike = {
  role: string;
  roleId: string | null;
  workspaceRole: { permissions: unknown } | null;
};

/**
 * True when this user can manage members (holds teams:manage).
 * Legacy admins with no workspace role still count, matching lib/auth-server.ts.
 */
export function canManageMembers(user: MemberLike): boolean {
  if (user.role === "admin" && !user.roleId) return true;
  return hasPermission(user.workspaceRole?.permissions, Permissions.TEAMS_MANAGE);
}

/**
 * Value for the legacy users.role column. Several routes still treat
 * role === "admin" as full access, so it must follow the workspace role:
 * only a role with every permission counts as "admin".
 */
export function legacyRoleFor(permissions: unknown): "admin" | "member" {
  return hasAllPermissions(permissions, Object.values(Permissions)) ? "admin" : "member";
}

/** Number of people in the workspace who can still manage members. */
export async function countMemberManagers(workspaceId: string): Promise<number> {
  const users = await prisma.user.findMany({
    where: { workspaceId },
    select: { role: true, roleId: true, workspaceRole: { select: { permissions: true } } },
  });
  return users.filter(canManageMembers).length;
}

/**
 * Writes an audit log row, the same way the password-change route does.
 * Never fails the request: a missing audit row must not undo the change.
 */
export async function writeAuditLog(
  workspaceId: string,
  userId: string,
  action: string,
  details: Record<string, unknown>
): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        workspaceId,
        userId,
        action,
        details: JSON.stringify({ ...details, timestamp: new Date().toISOString() }),
      },
    });
  } catch {
    // Non-fatal
  }
}

/** Maps the errors thrown by auth() / requirePermission() to HTTP status codes. */
export function authErrorStatus(error: unknown): { status: number; message: string } | null {
  if (!(error instanceof Error)) return null;
  if (error.message === "Unauthorized" || error.message === "User not found") {
    return { status: 401, message: "Unauthorized" };
  }
  if (error.message === "Forbidden: Insufficient permissions") {
    return { status: 403, message: "Only people who can manage members can do this." };
  }
  return null;
}
