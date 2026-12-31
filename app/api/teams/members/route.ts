import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { LimitExceededError } from "@/lib/billing/limits";
import { listWorkspaceMembers } from "@/lib/memberships";
import { InviteError, inviteSchema, inviteToWorkspace } from "@/app/api/workspace/members/invite";

/**
 * POST /api/teams/members — invite someone (the Invite dialogs). Needs teams:manage.
 * New emails get an account and a temporary password; an email that already has a Noviant account
 * gets a membership of this workspace instead (ENT-31). See app/api/workspace/members/invite.ts.
 */
export async function POST(request: NextRequest) {
  try {
    const currentUser = await requirePermission(Permissions.TEAMS_MANAGE);

    const body = await request.json().catch(() => null);
    const result = inviteSchema.safeParse(body);
    if (!result.success) {
      return errorResponse(result.error.issues[0]?.message || "Invalid input formatting", 400);
    }

    const invited = await inviteToWorkspace(currentUser, result.data, request);
    return successResponse(invited);
  } catch (error) {
    if (error instanceof InviteError) return errorResponse(error.message, error.status);
    if (error instanceof LimitExceededError) return errorResponse(error.message, 402);
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") {
      return errorResponse("Forbidden", 403);
    }
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) {
      return errorResponse("Unauthorized", 401);
    }
    console.error("Onboarding error:", (error as Error)?.message);
    return errorResponse("Internal server error", 500);
  }
}

export async function GET() {
  try {
    const currentUser = await requirePermission(Permissions.TEAMS_MANAGE);
    
    const rows = (await listWorkspaceMembers(currentUser.workspaceId))
      .filter((m) => m.status === "active")
      .sort((a, b) => b.joinedAt.getTime() - a.joinedAt.getTime());

    const members = rows.map(m => ({
      id: m.userId,
      name: m.name || "Unknown",
      email: m.email,
      role: m.workspaceRole?.name || m.role || "Member",
      joinedAt: m.joinedAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
      initials: (m.name || m.email).slice(0, 2).toUpperCase(),
    }));

    return successResponse({ members });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("GET members error:", error);
    return errorResponse("Internal server error", 500);
  }
}
