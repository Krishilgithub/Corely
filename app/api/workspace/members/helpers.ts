import { logAudit } from "@/lib/audit";
import { LimitExceededError } from "@/lib/billing/limits";

// Membership rules live in lib/memberships.ts; re-exported for the routes that import them from here.
export { canManageMembers, countMemberManagers, legacyRoleFor } from "@/lib/memberships";

/**
 * Writes an audit log row (through lib/audit.ts). Never fails the request: a missing audit row
 * must not undo the change. Kept for the routes that already call it; new code calls logAudit.
 */
export async function writeAuditLog(
  workspaceId: string,
  userId: string,
  action: string,
  details: Record<string, unknown>
): Promise<void> {
  await logAudit({
    workspaceId,
    userId,
    action,
    details: JSON.stringify({ ...details, timestamp: new Date().toISOString() }),
    metadata: details,
  });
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
