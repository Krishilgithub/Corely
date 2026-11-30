import { NextRequest } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { clientIp } from "@/lib/rate-limit";
import { consumeRecoveryCode, mfaAttemptsAllowed, recordMfaFailure, verifyTotp, workspaceRequiresMfa } from "@/lib/mfa";
import { mfaError } from "../shared";

export const dynamic = "force-dynamic";

const schema = z.object({
  password: z.string().max(1024).optional(),
  code: z.string().trim().min(6).max(32),
});

/**
 * POST /api/auth/mfa/disable { password, code }
 * Turns MFA off. Re-authentication: the current password (when the account has one) and a code
 * from the app (or a recovery code). Refused while a workspace the user belongs to requires MFA.
 */
export async function POST(request: NextRequest) {
  try {
    const { user, session } = await auth();
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Enter your password and a code from your authenticator app.", 400);

    const required = await prisma.membership.findMany({
      where: { userId: user.id, status: "active" },
      select: { workspace: { select: { name: true, settings: true } } },
    });
    const blocking = required.find((m) => workspaceRequiresMfa(m.workspace.settings)) ?? (workspaceRequiresMfa(user.workspace.settings) ? { workspace: user.workspace } : null);
    if (blocking) return errorResponse(`${blocking.workspace.name} requires two-factor authentication, so it can't be turned off.`, 409);

    const ip = clientIp(request.headers);
    if (!(await mfaAttemptsAllowed(user.id, ip))) return errorResponse("Too many wrong attempts. Wait 15 minutes and try again.", 429);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { passwordHash: true, mfaSecretEnc: true, mfaEnabledAt: true } });
    if (!row.mfaEnabledAt) return errorResponse("Two-factor authentication is already off.", 409);

    if (row.passwordHash && !(await bcrypt.compare(parsed.data.password ?? "", row.passwordHash))) {
      await recordMfaFailure(user.id, ip);
      return errorResponse("Your password is incorrect.", 400);
    }
    const code = parsed.data.code;
    const ok = /^\d{3}[\s-]?\d{3}$/.test(code) ? await verifyTotp(row.mfaSecretEnc, code, user.id) : await consumeRecoveryCode(user.id, code);
    if (!ok) {
      await recordMfaFailure(user.id, ip);
      return errorResponse("That code didn't work.", 400);
    }

    await prisma.user.update({ where: { id: user.id }, data: { mfaEnabledAt: null, mfaSecretEnc: null, mfaRecoveryCodes: [] } });
    await logAudit({
      workspaceId: session?.workspaceId ?? user.workspaceId,
      userId: user.id,
      action: "auth.mfa_disabled",
      details: "Turned off two-factor authentication",
      targetType: "user",
      targetId: user.id,
      request,
    });
    return successResponse({ enabled: false });
  } catch (error) {
    return mfaError(error, "POST /api/auth/mfa/disable");
  }
}
