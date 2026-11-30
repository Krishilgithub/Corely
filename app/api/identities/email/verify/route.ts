/**
 * POST /api/identities/email/verify  { email, code }
 * Checks the code mailed by POST /api/identities/email and, when it matches, links the email to
 * the caller (ExternalIdentity provider "email"), so documents shared with it in a tool match them.
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth-server";
import { rateLimit } from "@/lib/rate-limit";
import { logAudit } from "@/lib/audit";
import { errorResponse, successResponse } from "@/lib/api-response";
import { identityRouteError, presentIdentity, verifyEmailCode } from "../../shared";

export const dynamic = "force-dynamic";

const schema = z.object({
  email: z.string().trim().min(3).max(320),
  code: z.string().trim().min(1).max(20),
});

export async function POST(request: NextRequest) {
  try {
    const { user } = await auth();
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Enter the 6-digit code from the email", 400);

    const rl = await rateLimit({ key: `identity-verify:${user.id}`, limit: 10, windowSec: 900 });
    if (!rl.success) return errorResponse("Too many attempts. Wait a few minutes and try again.", 429);

    const result = await verifyEmailCode(user.id, parsed.data.email, parsed.data.code);
    if (!result.ok) return errorResponse(result.error, result.status);

    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "identity.add_email",
      targetType: "external_identity",
      targetId: result.identity.id,
      details: "Verified an alternate email for document access matching",
      request,
    });
    return successResponse({ identity: presentIdentity(result.identity) }, 201);
  } catch (error) {
    const e = identityRouteError(error, "POST /api/identities/email/verify");
    return errorResponse(e.message, e.status);
  }
}
