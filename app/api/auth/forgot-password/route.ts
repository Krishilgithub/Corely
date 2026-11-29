import { NextRequest, after } from "next/server";
import { z } from "zod";
import { successResponse, errorResponse } from "@/lib/api-response";
import { clientIp, emailKey, rateLimit } from "@/lib/rate-limit";
import { issueResetLink } from "./reset-link";

export const dynamic = "force-dynamic";

const schema = z.object({ email: z.string().trim().email().max(320) });

// Same answer whether or not the account exists, and whether or not the email went out.
const SENT = "If an account exists for that email, a reset link is on its way.";

export async function POST(req: NextRequest) {
  try {
    const ipLimit = await rateLimit({ key: `forgot:ip:${clientIp(req.headers)}`, limit: 5, windowSec: 15 * 60 });
    if (!ipLimit.success) {
      return errorResponse("Too many reset requests. Wait 15 minutes and try again.", 429);
    }

    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return errorResponse("Enter a valid email address.", 400);
    }
    const { email } = parsed.data;

    // At most 3 emails an hour to one address (stops inbox flooding). Over the limit
    // nothing is sent, but the answer stays the same so it reveals nothing.
    const perEmail = await rateLimit({ key: `forgot:email:${emailKey(email)}`, limit: 3, windowSec: 3600 });

    // The lookup, token write and email happen after the response is sent, so the
    // response time is the same for known and unknown addresses.
    if (perEmail.success) {
      after(() => issueResetLink(email));
    }

    return successResponse({ message: SENT });
  } catch (error) {
    console.error("Forgot password error:", (error as Error)?.message);
    return errorResponse("Internal server error", 500);
  }
}
