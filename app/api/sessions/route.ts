import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { describeUserAgent, listActiveSessions } from "@/lib/session";

export const dynamic = "force-dynamic";

/** GET /api/sessions — the caller's own signed-in devices (active sessions). */
export async function GET() {
  try {
    const { user, session } = await auth();
    const rows = await listActiveSessions(user.id);
    const sessions = rows.map((s) => {
      const ua = describeUserAgent(s.userAgent);
      return {
        id: s.id,
        current: s.id === session?.id,
        label: ua.label,
        browser: ua.browser,
        os: ua.os,
        device: ua.device,
        ip: s.ip,
        createdAt: s.createdAt,
        lastSeenAt: s.lastSeenAt,
        expiresAt: s.expiresAt,
      };
    });
    // The current device first, then most recently active.
    sessions.sort((a, b) => Number(b.current) - Number(a.current));
    return successResponse({ sessions });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("GET /api/sessions error:", (error as Error)?.message);
    return errorResponse("Internal Server Error", 500);
  }
}
