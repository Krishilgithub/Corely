import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { identityError, requireIdentityAdmin } from "../../sso/shared";

export const dynamic = "force-dynamic";

/** DELETE /api/settings/domains/:id — removes a domain. SSO stops routing (and enforcing) for it. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const user = await requireIdentityAdmin();
    const row = await prisma.verifiedDomain.findFirst({ where: { id, workspaceId: user.workspaceId } });
    if (!row) return errorResponse("Domain not found", 404);
    await prisma.verifiedDomain.delete({ where: { id } });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "domain.remove",
      details: `Removed the domain ${row.domain}`,
      targetType: "domain",
      targetId: id,
      request,
    });
    return successResponse({ deleted: true });
  } catch (error) {
    return identityError(error, "DELETE /api/settings/domains/[id]");
  }
}
