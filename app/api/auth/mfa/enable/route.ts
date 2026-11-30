import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { authAllowingMfaPending } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { clientIp } from "@/lib/rate-limit";
import { revokeAllSessions } from "@/lib/session";
import { generateRecoveryCodes, mfaAttemptsAllowed, recordMfaFailure, verifyTotp } from "@/lib/mfa";
import { markSessionVerified, mfaError, nextPath, upgradeToFullSession } from "../shared";

export const dynamic = "force-dynamic";

const schema = z.object({ code: z.string().trim().min(6).max(12), next: z.string().max(2048).optional() });

/**
 * POST /api/auth/mfa/enable { code } — confirms enrolment with a code from the app. Turns MFA on,
 * returns 10 recovery codes (shown once), keeps this device signed in (verified) and signs out every
 * other device. On an "enroll" pending session it completes the sign-in.
 */
export async function POST(request: NextRequest) {
  try {
    const { user, session, mfaPending } = await authAllowingMfaPending();
    if (mfaPending === "verify") return errorResponse("Enter the code from your authenticator app first.", 403);
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Enter the 6-digit code from your authenticator app.", 400);

    const ip = clientIp(request.headers);
    if (!(await mfaAttemptsAllowed(user.id, ip))) return errorResponse("Too many wrong codes. Wait 15 minutes and try again.", 429);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { mfaSecretEnc: true, mfaEnabledAt: true } });
    if (row.mfaEnabledAt) return errorResponse("Two-factor authentication is already on.", 409);
    if (!row.mfaSecretEnc) return errorResponse("Start the set-up again.", 400);

    if (!(await verifyTotp(row.mfaSecretEnc, parsed.data.code, user.id))) {
      await recordMfaFailure(user.id, ip);
      return errorResponse("That code didn't work. Check the time on your phone and try the newest code.", 400);
    }

    const { codes, hashes } = generateRecoveryCodes();
    await prisma.user.update({ where: { id: user.id }, data: { mfaEnabledAt: new Date(), mfaRecoveryCodes: hashes } });

    let currentId = session.id;
    if (mfaPending === "enroll") {
      currentId = (await upgradeToFullSession(session, user, request.headers)).id;
    } else {
      await markSessionVerified(session.id);
    }
    await revokeAllSessions(user.id, { exceptSessionId: currentId });

    await logAudit({
      workspaceId: session.workspaceId,
      userId: user.id,
      action: "auth.mfa_enabled",
      details: "Turned on two-factor authentication",
      targetType: "user",
      targetId: user.id,
      request,
    });
    return successResponse({ enabled: true, recoveryCodes: codes, next: mfaPending ? nextPath(parsed.data.next) : null });
  } catch (error) {
    return mfaError(error, "POST /api/auth/mfa/enable");
  }
}
