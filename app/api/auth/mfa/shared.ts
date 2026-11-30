/** Helpers shared by the MFA routes (app/api/auth/mfa/**). */
import { prisma } from "@/lib/db";
import { errorResponse } from "@/lib/api-response";
import { revokeSession, startSession, type SessionRow } from "@/lib/session";
import { safeNextPath } from "@/lib/safe-next";

/** Replaces a pending (or any) session with a full, MFA-verified one on this device. */
export async function upgradeToFullSession(
  session: SessionRow,
  user: { id: string; email: string },
  headers: Headers
): Promise<SessionRow> {
  await revokeSession(session.id, user.id);
  return startSession({ id: user.id, email: user.email, workspaceId: session.workspaceId }, headers, { mfaVerified: true });
}

/** Marks the current full session as having passed MFA (after enrolling on it). */
export async function markSessionVerified(sessionId: string) {
  await prisma.session.update({ where: { id: sessionId }, data: { mfaVerified: true } });
}

export function nextPath(value: unknown): string {
  return (typeof value === "string" && safeNextPath(value)) || "/dashboard";
}

export function mfaError(error: unknown, route: string) {
  if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Your sign-in has expired. Sign in again.", 401);
  if (error instanceof Error && error.message.startsWith("Encryption is not configured")) {
    console.error(`${route}: ENCRYPTION_KEYS is not set`);
    return errorResponse("Two-factor authentication isn't available: the server's encryption key isn't configured.", 503);
  }
  console.error(`${route} error:`, (error as Error)?.message);
  return errorResponse("Internal Server Error", 500);
}
