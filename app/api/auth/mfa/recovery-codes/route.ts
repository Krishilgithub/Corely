import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { clientIp } from "@/lib/rate-limit";
import { generateRecoveryCodes, mfaAttemptsAllowed, recordMfaFailure, verifyTotp } from "@/lib/mfa";
import { mfaError } from "../shared";

export const dynamic = "force-dynamic";

const schema = z.object({ code: z.string().trim().min(6).max(12) });

/**
 * POST /api/auth/mfa/recovery-codes { code } — replaces every recovery code with 10 new ones
 * (shown once). Needs a current code from the authenticator app.
 */
export async function POST(request: NextRequest) {
  try {
    const { user, session } = await auth();
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Enter the 6-digit code from your authenticator app.", 400);
    const ip = clientIp(request.headers);
    if (!(await mfaAttemptsAllowed(user.id, ip))) return errorResponse("Too many wrong codes. Wait 15 minutes and try again.", 429);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { mfaSecretEnc: true, mfaEnabledAt: true } });
    if (!row.mfaEnabledAt) return errorResponse("Turn on two-factor authentication first.", 409);
    if (!(await verifyTotp(row.mfaSecretEnc, parsed.data.code, user.id))) {
      await recordMfaFailure(user.id, ip);
      return errorResponse("That code didn't work. Try the newest code in your app.", 400);
    }
    const { codes, hashes } = generateRecoveryCodes();
    await prisma.user.update({ where: { id: user.id }, data: { mfaRecoveryCodes: hashes } });
    await logAudit({
      workspaceId: session?.workspaceId ?? user.workspaceId,
      userId: user.id,
      action: "auth.mfa_recovery_regenerated",
      details: "Generated new two-factor recovery codes",
      targetType: "user",
      targetId: user.id,
      request,
    });
    return successResponse({ recoveryCodes: codes });
  } catch (error) {
    return mfaError(error, "POST /api/auth/mfa/recovery-codes");
  }
}
