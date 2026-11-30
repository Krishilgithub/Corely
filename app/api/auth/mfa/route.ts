import { prisma } from "@/lib/db";
import { authAllowingMfaPending } from "@/lib/auth-server";
import { successResponse } from "@/lib/api-response";
import { recoveryCodesLeft, workspaceRequiresMfa } from "@/lib/mfa";
import { mfaError } from "./shared";

export const dynamic = "force-dynamic";

/**
 * GET /api/auth/mfa — the caller's own two-factor status. Also answers an "MFA pending" session
 * (the /login/mfa page), so it says which step is pending: "verify" or "enroll".
 */
export async function GET() {
  try {
    const { user, session, mfaPending } = await authAllowingMfaPending();
    const [row, workspace] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { mfaEnabledAt: true, mfaRecoveryCodes: true, email: true } }),
      prisma.workspace.findUnique({ where: { id: session.workspaceId }, select: { name: true, settings: true } }),
    ]);
    return successResponse({
      pending: mfaPending,
      email: row.email,
      enabled: Boolean(row.mfaEnabledAt),
      enabledAt: row.mfaEnabledAt?.toISOString() ?? null,
      recoveryCodesLeft: row.mfaEnabledAt ? recoveryCodesLeft(row.mfaRecoveryCodes) : 0,
      requiredByWorkspace: workspaceRequiresMfa(workspace?.settings),
      workspaceName: mfaPending ? null : workspace?.name ?? null,
    });
  } catch (error) {
    return mfaError(error, "GET /api/auth/mfa");
  }
}
