/**
 * POST /api/bots/link/preview  { token }
 * What a bot link would connect, for the confirmation dialog, without using the token.
 * Signed-in users only; reveals only the chat account's display name and the workspace it is for.
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { rateLimit } from "@/lib/rate-limit";
import { errorResponse, successResponse } from "@/lib/api-response";
import { peekLinkToken } from "@/lib/bots/identity";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ token: z.string().min(20).max(200) });

export async function POST(request: NextRequest) {
  try {
    const { user } = await auth();
    const rl = await rateLimit({ key: `bot:link-preview:${user.id}`, limit: 30, windowSec: 600 });
    if (!rl.success) return errorResponse("Too many attempts. Wait a few minutes and try again.", 429);
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("This link is invalid", 400);
    const pending = await peekLinkToken(parsed.data.token);
    if (!pending) return errorResponse("This link has expired or was already used. Ask Noviant again in Slack or Teams for a new one.", 410);
    const workspace = pending.workspaceId
      ? await prisma.workspace.findUnique({ where: { id: pending.workspaceId }, select: { name: true } })
      : null;
    return successResponse({
      provider: pending.provider,
      displayName: pending.displayName,
      email: pending.email,
      workspaceName: workspace?.name ?? null,
      expiresAt: pending.expiresAt.toISOString(),
      signedInAs: user.email,
    });
  } catch (err) {
    if (err instanceof Error && (err.message === "Unauthorized" || err.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("POST /api/bots/link/preview error:", err instanceof Error ? err.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
