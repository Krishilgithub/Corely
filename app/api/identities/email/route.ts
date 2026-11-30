/**
 * POST /api/identities/email  { email }
 * Mails a 6-digit code to an alternate work email the caller wants matched against restricted
 * documents. Nothing is linked until POST /api/identities/email/verify gets the code.
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth-server";
import { rateLimit } from "@/lib/rate-limit";
import { errorResponse, successResponse } from "@/lib/api-response";
import { normalizeEmail } from "@/lib/document-access";
import { identityRouteError, startEmailVerification } from "../shared";

export const dynamic = "force-dynamic";

const schema = z.object({ email: z.string().trim().min(3).max(320) });

export async function POST(request: NextRequest) {
  try {
    const { user } = await auth();
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Enter a valid email address", 400);

    // Codes cost an email each: per person, and per target address so nobody can flood an inbox.
    const target = normalizeEmail(parsed.data.email) ?? "invalid";
    const [mine, theirs] = await Promise.all([
      rateLimit({ key: `identity-email:user:${user.id}`, limit: 5, windowSec: 3600 }),
      rateLimit({ key: `identity-email:to:${target}`, limit: 3, windowSec: 3600 }),
    ]);
    if (!mine.success || !theirs.success) {
      return errorResponse("Too many codes sent. Try again in an hour.", 429);
    }

    const result = await startEmailVerification(user, parsed.data.email);
    if (!result.ok) return errorResponse(result.error, result.status);
    return successResponse({ sent: true, expiresInMinutes: 10 });
  } catch (error) {
    const e = identityRouteError(error, "POST /api/identities/email");
    return errorResponse(e.message, e.status);
  }
}
