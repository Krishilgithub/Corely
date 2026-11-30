import { NextRequest } from "next/server";
import { z } from "zod";
import { successResponse, errorResponse } from "@/lib/api-response";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { connectionForEmail } from "@/lib/sso/connections";

export const dynamic = "force-dynamic";

const schema = z.object({ email: z.string().trim().email().max(320) });

/**
 * POST /api/auth/sso/lookup { email }
 * Public on purpose ("Sign in with SSO"): says whether the email's domain signs in with SSO and
 * where to start. Reveals only that a domain uses SSO, never whether an account exists.
 */
export async function POST(request: NextRequest) {
  const limited = await rateLimit({ key: `sso:lookup:${clientIp(request.headers)}`, limit: 30, windowSec: 300 });
  if (!limited.success) return errorResponse("Too many attempts. Wait a few minutes and try again.", 429);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return errorResponse("Enter a valid work email address.", 400);
  try {
    const connection = await connectionForEmail(parsed.data.email);
    if (!connection) return successResponse({ sso: false });
    return successResponse({
      sso: true,
      name: connection.name,
      startUrl: `/api/auth/sso/start?connection=${connection.id}&email=${encodeURIComponent(parsed.data.email)}`,
    });
  } catch (err) {
    console.error("[sso] lookup failed:", (err as Error)?.message);
    return errorResponse("Internal server error", 500);
  }
}
