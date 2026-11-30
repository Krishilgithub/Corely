import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { identityError, requireIdentityAdmin } from "../../sso/shared";

export const dynamic = "force-dynamic";

/** DELETE /api/settings/scim-tokens/:id — revokes a SCIM token immediately. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const user = await requireIdentityAdmin();
    const row = await prisma.scimToken.findFirst({ where: { id, workspaceId: user.workspaceId, revokedAt: null } });
    if (!row) return errorResponse("SCIM token not found", 404);
    await prisma.scimToken.update({ where: { id }, data: { revokedAt: new Date() } });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "scim.token_revoke",
      details: `Revoked the SCIM token "${row.name}"`,
      targetType: "scim_token",
      targetId: id,
      request,
    });
    return successResponse({ revoked: true });
  } catch (error) {
    return identityError(error, "DELETE /api/settings/scim-tokens/[id]");
  }
}
