import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { clearSessionCookie, revokeSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** DELETE /api/sessions/:sessionId — signs out one of the caller's own devices. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  try {
    const { user, session } = await auth();
    const { sessionId } = await params;
    if (!UUID_RE.test(sessionId)) return errorResponse("Session not found", 404);

    // Scoped to the caller: someone else's session id simply isn't found.
    const revoked = await revokeSession(sessionId, user.id);
    if (!revoked) return errorResponse("Session not found", 404);

    const current = sessionId === session?.id;
    if (current) await clearSessionCookie();
    return successResponse({ revoked: true, current });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("DELETE /api/sessions/[sessionId] error:", (error as Error)?.message);
    return errorResponse("Internal Server Error", 500);
  }
}
