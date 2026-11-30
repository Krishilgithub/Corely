import { NextRequest } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { clearSessionCookie } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit";
import { authFailure } from "@/lib/compliance/http";
import { accountDeletionBlockers, deleteAccount, ErasureError } from "@/lib/compliance/erasure";

export const dynamic = "force-dynamic";

/** GET: can I delete my account? Returns the blockers (sole admin / sole member) if not. */
export async function GET() {
  try {
    const { user } = await auth();
    const blockers = await accountDeletionBlockers(user.id);
    return successResponse({ canDelete: blockers.length === 0, blockers });
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    console.error("GET /api/compliance/account error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}

const deleteSchema = z.object({ confirmEmail: z.string().trim().min(3).max(320) });

/** DELETE { confirmEmail }: delete my account everywhere (see lib/compliance/erasure.ts), then sign out. */
export async function DELETE(request: NextRequest) {
  try {
    const { user } = await auth();
    const rl = await rateLimit({ key: `account-delete:${user.id}`, limit: 5, windowSec: 3600 });
    if (!rl.success) return errorResponse("Too many attempts. Try again later.", 429);
    const parsed = deleteSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success || parsed.data.confirmEmail.toLowerCase() !== user.email.toLowerCase()) {
      return errorResponse("Type your email address exactly to confirm.", 400);
    }
    await deleteAccount({ userId: user.id, request });
    await clearSessionCookie();
    return successResponse({ deleted: true });
  } catch (error) {
    if (error instanceof ErasureError) return errorResponse(error.message, error.status);
    const denied = authFailure(error);
    if (denied) return denied;
    console.error("DELETE /api/compliance/account error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
