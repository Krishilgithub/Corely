import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { revokeAllSessions } from "@/lib/session";

export const dynamic = "force-dynamic";

/** POST /api/sessions/revoke-others — signs out every device of the caller except this one. */
export async function POST() {
  try {
    const { user, session } = await auth();
    const count = await revokeAllSessions(user.id, { exceptSessionId: session?.id ?? null });
    return successResponse({ revoked: count });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("POST /api/sessions/revoke-others error:", (error as Error)?.message);
    return errorResponse("Internal Server Error", 500);
  }
}
