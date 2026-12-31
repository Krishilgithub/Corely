import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { checkDomainTxt, txtRecordValue } from "@/lib/sso/domains";
import { identityError, requireIdentityAdmin } from "../../../sso/shared";

export const dynamic = "force-dynamic";

/**
 * POST /api/settings/domains/:id/verify — looks up the domain's DNS TXT records for
 * `noviant-verification=<token>` and marks the domain verified when it is there.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const user = await requireIdentityAdmin();
    const row = await prisma.verifiedDomain.findFirst({ where: { id, workspaceId: user.workspaceId } });
    if (!row) return errorResponse("Domain not found", 404);
    if (row.verifiedAt) return successResponse({ verified: true, verifiedAt: row.verifiedAt.toISOString() });

    const limited = await rateLimit({ key: `domain:verify:${id}`, limit: 20, windowSec: 3600 });
    if (!limited.success) return errorResponse("Too many checks. DNS changes can take up to an hour; try again later.", 429);

    const result = await checkDomainTxt(row.domain, row.verificationToken);
    if (!result.verified) {
      return successResponse({
        verified: false,
        message: `${result.error ?? "The TXT record wasn't found."} Add a TXT record on ${row.domain} with the value ${txtRecordValue(row.verificationToken)}. DNS changes can take a few minutes to an hour.`,
      });
    }
    const updated = await prisma.verifiedDomain.update({ where: { id }, data: { verifiedAt: new Date() } });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "domain.verify",
      details: `Verified the domain ${row.domain} by DNS`,
      targetType: "domain",
      targetId: id,
      request,
    });
    return successResponse({ verified: true, verifiedAt: updated.verifiedAt!.toISOString() });
  } catch (error) {
    return identityError(error, "POST /api/settings/domains/[id]/verify");
  }
}
