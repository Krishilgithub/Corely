import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { canManageMembers, listWorkspaceMembers } from "@/lib/memberships";
import { authErrorStatus } from "./helpers";
import { InviteError, inviteSchema, inviteToWorkspace } from "./invite";

export const dynamic = "force-dynamic";

/**
 * GET /api/workspace/members
 * Everyone in the caller's active workspace (memberships, ENT-31), with their role and status.
 * Needs teams:manage. Only safe fields are returned.
 */
export async function GET() {
  try {
    const currentUser = await requirePermission(Permissions.TEAMS_MANAGE);
    const rows = await listWorkspaceMembers(currentUser.workspaceId);

    const members = rows.map((m) => ({
      id: m.userId,
      name: m.name,
      email: m.email,
      avatarUrl: m.avatarUrl,
      roleId: m.workspaceRole?.id ?? null,
      roleName: m.workspaceRole?.name ?? (m.role === "admin" ? "Admin" : "Member"),
      canManageMembers: canManageMembers(m),
      status: m.status,
      mfaEnabled: m.mfaEnabled,
      lastLoginAt: m.lastLoginAt?.toISOString() ?? null,
      joinedAt: m.joinedAt.toISOString(),
      isCurrentUser: m.userId === currentUser.id,
    }));

    return successResponse({ members });
  } catch (error) {
    const known = authErrorStatus(error);
    if (known) return errorResponse(known.message, known.status);
    console.error("GET /api/workspace/members error:", (error as Error)?.message);
    return errorResponse("Internal Server Error", 500);
  }
}

/**
 * POST /api/workspace/members  { email, name, roleId, teamIds? }
 * Invites someone. An email that already has a Noviant account is added as a member instead of
 * being refused (ENT-31). Needs teams:manage; checks the seat limit (402 when over the plan).
 */
export async function POST(request: NextRequest) {
  try {
    const currentUser = await requirePermission(Permissions.TEAMS_MANAGE);
    const parsed = inviteSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid request", 400);
    return successResponse(await inviteToWorkspace(currentUser, parsed.data, request));
  } catch (error) {
    if (error instanceof InviteError) return errorResponse(error.message, error.status);
    const known = authErrorStatus(error);
    if (known) return errorResponse(known.message, known.status);
    console.error("POST /api/workspace/members error:", (error as Error)?.message);
    return errorResponse("Internal Server Error", 500);
  }
}
