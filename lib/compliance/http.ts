import { errorResponse } from "@/lib/api-response";
import { hasPermission, type Permission } from "@/lib/rbac";

/** 401/403 for the errors auth() / requirePermission() throw, or null for anything else. */
export function authFailure(error: unknown, forbiddenMessage = "You don't have permission to do that."): Response | null {
  if (!(error instanceof Error)) return null;
  if (error.message === "Unauthorized" || error.message === "User not found") return errorResponse("Unauthorized", 401);
  if (error.message === "Forbidden: Insufficient permissions") return errorResponse(forbiddenMessage, 403);
  return null;
}

export function holds(user: { workspaceRole?: { permissions: unknown } | null }, permission: Permission): boolean {
  return hasPermission(user.workspaceRole?.permissions, permission);
}
