/** Helpers for the workspace switcher routes (ENT-31). */
import { errorResponse } from "@/lib/api-response";
import { LimitExceededError } from "@/lib/billing/limits";
import { revokeSession, startSession, type SessionRow } from "@/lib/session";

/**
 * Moves this device into another workspace: the current session is revoked and a new one is
 * issued for `workspaceId` (same device, same MFA state). Callers check membership first.
 */
export async function reissueSessionFor(
  session: SessionRow | null,
  user: { id: string; email: string },
  workspaceId: string,
  headers: Headers
): Promise<SessionRow> {
  if (session) await revokeSession(session.id, user.id);
  return startSession({ id: user.id, email: user.email, workspaceId }, headers, { mfaVerified: session?.mfaVerified ?? false });
}

export function workspacesError(error: unknown, route: string) {
  if (error instanceof LimitExceededError) return errorResponse(error.message, 402);
  if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
  console.error(`${route} error:`, (error as Error)?.message);
  return errorResponse("Internal Server Error", 500);
}
