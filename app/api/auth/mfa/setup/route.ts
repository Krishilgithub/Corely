import { prisma } from "@/lib/db";
import { authAllowingMfaPending } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { encryptSecret, newTotpSecret, otpauthUri, qrDataUrl } from "@/lib/mfa";
import { rateLimit } from "@/lib/rate-limit";
import { mfaError } from "../shared";

export const dynamic = "force-dynamic";

/**
 * POST /api/auth/mfa/setup — starts enrolment: a new TOTP secret (stored encrypted, not in force
 * until confirmed with /api/auth/mfa/enable) and its QR code. Works on a full session, or on an
 * "enroll" pending session when the workspace requires MFA. Refused when MFA is already on.
 */
export async function POST() {
  try {
    const { user, mfaPending } = await authAllowingMfaPending();
    if (mfaPending === "verify") return errorResponse("Enter the code from your authenticator app first.", 403);

    const limited = await rateLimit({ key: `mfa:setup:${user.id}`, limit: 10, windowSec: 3600 });
    if (!limited.success) return errorResponse("Too many attempts. Try again later.", 429);

    const current = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { mfaEnabledAt: true } });
    if (current.mfaEnabledAt) return errorResponse("Two-factor authentication is already on.", 409);

    const secret = newTotpSecret();
    await prisma.user.update({ where: { id: user.id }, data: { mfaSecretEnc: encryptSecret(secret), mfaRecoveryCodes: [] } });
    const uri = otpauthUri(secret, user.email);
    return successResponse({ secret, uri, qr: await qrDataUrl(uri) });
  } catch (error) {
    return mfaError(error, "POST /api/auth/mfa/setup");
  }
}
