import type { Prisma } from "@prisma/client";
import { logAudit } from "@/lib/audit";
import { LimitExceededError } from "@/lib/billing/limits";

// Membership rules live in lib/memberships.ts; re-exported for the routes that import them from here.
export { canManageMembers, countMemberManagers, legacyRoleFor } from "@/lib/memberships";

/**
 * Writes an audit log row through lib/audit.ts logAudit, so it joins the workspace's hash chain.
 * Never fails the request: a missing audit row must not undo the change. Kept for the routes that
 * already call it; new code calls logAudit directly.
 */
export async function writeAuditLog(
  workspaceId: string,
  userId: string,
  action: string,
  details: Record<string, unknown>,
  extra: { targetType?: string; targetId?: string; request?: Request | null } = {}
): Promise<void> {
  await logAudit({
    workspaceId,
    userId,
    action,
    targetType: extra.targetType ?? null,
    targetId: extra.targetId ?? null,
    details: JSON.stringify({ ...details, timestamp: new Date().toISOString() }),
    metadata: details,
    request: extra.request ?? null,
  });
}

/**
 * Prisma filter for the people who are active members of a workspace (ENT-31): an active
 * Membership there, or, for "legacy" users created before memberships, no membership rows at all
 * and this as their home workspace (the same rule as lib/memberships.ts listWorkspaceMembers).
 * Users deactivated everywhere are excluded. Use it instead of `users.workspace_id = …`, which
 * misses people invited from another workspace and counts people who left.
 */
export function activeMemberWhere(workspaceId: string): Prisma.UserWhereInput {
  return {
    status: { not: "deactivated" },
    OR: [
      { memberships: { some: { workspaceId, status: "active" } } },
      { workspaceId, memberships: { none: {} } },
    ],
  };
}

/** Maps the errors thrown by auth() / requirePermission() (and plan limits) to HTTP status codes. */
export function authErrorStatus(error: unknown): { status: number; message: string } | null {
  if (error instanceof LimitExceededError) return { status: 402, message: error.message };
  if (!(error instanceof Error)) return null;
  if (error.message === "Unauthorized" || error.message === "User not found") {
    return { status: 401, message: "Unauthorized" };
  }
  if (error.message === "Forbidden: Insufficient permissions") {
    return { status: 403, message: "Only people who can manage members can do this." };
  }
  return null;
}
