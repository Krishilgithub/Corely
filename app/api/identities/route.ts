/**
 * GET /api/identities   The caller's own connected accounts (CON-02): tool accounts linked when
 *                       they connected a source, and alternate emails they verified. Restricted
 *                       documents from a tool are matched to the caller through these.
 * Removing one: DELETE /api/identities/:identityId. Adding an email: POST /api/identities/email.
 */
import { auth } from "@/lib/auth-server";
import { prisma } from "@/lib/db";
import { errorResponse, successResponse } from "@/lib/api-response";
import { isDirectoryIdentity } from "@/lib/document-access";
import { IDENTITY_SELECT, identityRouteError, presentIdentity } from "./shared";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { user } = await auth();
    const rows = await prisma.externalIdentity.findMany({
      where: { userId: user.id },
      orderBy: [{ provider: "asc" }, { createdAt: "asc" }],
      select: IDENTITY_SELECT,
    });
    // SSO/SCIM links belong to the identity provider: not shown, not removable here.
    const accounts = rows.filter((r) => !isDirectoryIdentity(r.provider));
    return successResponse({ primaryEmail: user.email, identities: accounts.map(presentIdentity) });
  } catch (error) {
    const e = identityRouteError(error, "GET /api/identities");
    return errorResponse(e.message, e.status);
  }
}
