import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { isPublicEmailDomain, newVerificationToken, normalizeDomain, txtRecordValue } from "@/lib/sso/domains";
import { identityError, requireIdentityAdmin } from "../sso/shared";

export const dynamic = "force-dynamic";

const schema = z.object({ domain: z.string().trim().min(3).max(253) });

/**
 * POST /api/settings/domains { domain } — claims an email domain and returns the DNS TXT record
 * that proves ownership. A domain another workspace has VERIFIED can't be claimed; an unverified
 * claim gives no rights, so it can be taken over. Needs settings:manage.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requireIdentityAdmin();
    const parsed = schema.safeParse(await request.json().catch(() => null));
    const domain = parsed.success ? normalizeDomain(parsed.data.domain) : null;
    if (!domain) return errorResponse("Enter a domain like acme.com", 400);
    if (isPublicEmailDomain(domain)) return errorResponse("Public email domains (like gmail.com) can't be verified.", 400);

    const count = await prisma.verifiedDomain.count({ where: { workspaceId: user.workspaceId } });
    if (count >= 20) return errorResponse("A workspace can have at most 20 domains.", 409);

    const existing = await prisma.verifiedDomain.findUnique({ where: { domain } });
    if (existing?.workspaceId === user.workspaceId) return errorResponse("This domain is already on the list.", 409);
    if (existing?.verifiedAt) return errorResponse("Another workspace has already verified this domain. Contact support if it's yours.", 409);

    const row = await prisma.$transaction(async (tx) => {
      if (existing) await tx.verifiedDomain.delete({ where: { id: existing.id } });
      return tx.verifiedDomain.create({ data: { workspaceId: user.workspaceId, domain, verificationToken: newVerificationToken() } });
    });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "domain.add",
      details: `Added the domain ${domain} (waiting for DNS verification)`,
      targetType: "domain",
      targetId: row.id,
      request,
    });
    return successResponse(
      { domain: { id: row.id, domain: row.domain, verifiedAt: null, txtName: row.domain, txtValue: txtRecordValue(row.verificationToken), createdAt: row.createdAt.toISOString() } },
      201
    );
  } catch (error) {
    return identityError(error, "POST /api/settings/domains");
  }
}
