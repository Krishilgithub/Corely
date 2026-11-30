import { NextRequest } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { authFailure } from "@/lib/compliance/http";
import { ErasureError, eraseMemberPersonalData } from "@/lib/compliance/erasure";
import { findWorkspaceMember } from "@/lib/memberships";

export const dynamic = "force-dynamic";

const schema = z.object({
  userId: z.string().uuid(),
  /** The member's email, typed to confirm. */
  confirmEmail: z.string().trim().min(3).max(320),
});

/**
 * POST /api/compliance/erasure (members:manage): erase a member's personal data in this workspace
 * (chats, hand-written memories, notifications, sessions, exports, connected identities; their name,
 * IP and agent on audit rows are anonymised). The account stays; remove the member separately.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.MEMBERS_MANAGE);
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Pick a member and type their email to confirm.", 400);
    const member = await findWorkspaceMember(user.workspaceId, parsed.data.userId);
    if (!member) return errorResponse("Member not found", 404);
    if (member.email.toLowerCase() !== parsed.data.confirmEmail.toLowerCase()) {
      return errorResponse("The email you typed doesn't match this member.", 400);
    }
    const summary = await eraseMemberPersonalData({
      workspaceId: user.workspaceId,
      targetUserId: member.userId,
      actorUserId: user.id,
      request,
    });
    return successResponse({ summary });
  } catch (error) {
    if (error instanceof ErasureError) return errorResponse(error.message, error.status);
    const denied = authFailure(error, "Only members who can manage members can erase personal data.");
    if (denied) return denied;
    console.error("POST /api/compliance/erasure error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
