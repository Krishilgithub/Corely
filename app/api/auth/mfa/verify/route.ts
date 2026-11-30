import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { authAllowingMfaPending } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { clientIp } from "@/lib/rate-limit";
import { consumeRecoveryCode, mfaAttemptsAllowed, recordMfaFailure, recoveryCodesLeft, verifyTotp } from "@/lib/mfa";
import { mfaError, nextPath, upgradeToFullSession } from "../shared";

export const dynamic = "force-dynamic";

const schema = z
  .object({
    code: z.string().trim().max(12).optional(),
    recoveryCode: z.string().trim().max(32).optional(),
    next: z.string().max(2048).optional(),
  })
  .refine((v) => Boolean(v.code) !== Boolean(v.recoveryCode), "Enter a code");

/**
 * POST /api/auth/mfa/verify { code } | { recoveryCode }
 * The second step of a password sign-in. Only an "MFA pending" (verify) session may call it. On a
 * valid code the pending session is replaced by a full one. Wrong codes are rate limited per user
 * and per IP; codes can't be replayed and recovery codes work once.
 */
export async function POST(request: NextRequest) {
  try {
    const { user, session, mfaPending } = await authAllowingMfaPending();
    if (mfaPending !== "verify") return errorResponse("There is no sign-in waiting for a code.", 400);

    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Enter the 6-digit code from your authenticator app.", 400);

    const ip = clientIp(request.headers);
    if (!(await mfaAttemptsAllowed(user.id, ip))) {
      return errorResponse("Too many wrong codes. Wait 15 minutes and sign in again.", 429);
    }

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { mfaSecretEnc: true, mfaEnabledAt: true, mfaRecoveryCodes: true } });
    if (!row.mfaEnabledAt) return errorResponse("Two-factor authentication isn't on for this account. Sign in again.", 400);

    const usedRecovery = Boolean(parsed.data.recoveryCode);
    const ok = usedRecovery
      ? await consumeRecoveryCode(user.id, parsed.data.recoveryCode!)
      : await verifyTotp(row.mfaSecretEnc, parsed.data.code!, user.id);

    if (!ok) {
      await recordMfaFailure(user.id, ip);
      await logAudit({
        workspaceId: session.workspaceId,
        userId: user.id,
        action: "auth.mfa_failed",
        details: usedRecovery ? "Wrong recovery code" : "Wrong two-factor code",
        targetType: "user",
        targetId: user.id,
        request,
      });
      return errorResponse(usedRecovery ? "That recovery code didn't work. Each code works once." : "That code didn't work. Try the newest code in your app.", 400);
    }

    await upgradeToFullSession(session, user, request.headers);
    const left = usedRecovery ? recoveryCodesLeft((await prisma.user.findUnique({ where: { id: user.id }, select: { mfaRecoveryCodes: true } }))?.mfaRecoveryCodes) : null;
    await logAudit({
      workspaceId: session.workspaceId,
      userId: user.id,
      action: usedRecovery ? "auth.mfa_recovery_used" : "auth.login",
      details: usedRecovery ? `Signed in with a recovery code (${left} left)` : "Signed in with password and two-factor code",
      targetType: "user",
      targetId: user.id,
      request,
    });
    return successResponse({ verified: true, next: nextPath(parsed.data.next), recoveryCodesLeft: left });
  } catch (error) {
    return mfaError(error, "POST /api/auth/mfa/verify");
  }
}
