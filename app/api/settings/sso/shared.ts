/** Shared by the identity settings routes: SSO connections, domains, SCIM tokens, security. */
import { errorResponse } from "@/lib/api-response";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";

/** Identity settings need settings:manage (workspace admins). */
export function requireIdentityAdmin() {
  return requirePermission(Permissions.SETTINGS_MANAGE);
}

export function identityError(error: unknown, route: string) {
  if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
  if (error instanceof Error && error.message.startsWith("Forbidden")) {
    return errorResponse("Only workspace admins can change sign-in settings.", 403);
  }
  console.error(`${route} error:`, (error as Error)?.message);
  return errorResponse("Internal Server Error", 500);
}
