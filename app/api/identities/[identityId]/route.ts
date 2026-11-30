/**
 * DELETE /api/identities/:identityId   Unlink one of the caller's own connected accounts.
 * Someone else's identity is reported as not found. Documents restricted to that account stop
 * matching the caller at once; reconnecting the tool links the account again.
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth-server";
import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { isDirectoryIdentity } from "@/lib/document-access";
import { errorResponse, successResponse } from "@/lib/api-response";
import { identityRouteError, presentIdentity, IDENTITY_SELECT } from "../shared";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ identityId: string }> };

export async function DELETE(request: NextRequest, { params }: Ctx) {
  try {
    const { user } = await auth();
    const { identityId } = await params;
    if (!z.string().uuid().safeParse(identityId).success) return errorResponse("Connected account not found", 404);

    const row = await prisma.externalIdentity.findFirst({ where: { id: identityId, userId: user.id }, select: IDENTITY_SELECT });
    // SSO/SCIM links are managed by the identity provider.
    if (!row || isDirectoryIdentity(row.provider)) return errorResponse("Connected account not found", 404);
    await prisma.externalIdentity.deleteMany({ where: { id: row.id, userId: user.id } });

    const shown = presentIdentity(row);
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "identity.delete",
      targetType: "external_identity",
      targetId: row.id,
      details: `Removed connected account (${row.provider})`,
      metadata: { provider: row.provider, kind: shown.kind },
      request,
    });
    return successResponse({ deleted: true });
  } catch (error) {
    const e = identityRouteError(error, "DELETE /api/identities/[identityId]");
    return errorResponse(e.message, e.status);
  }
}
