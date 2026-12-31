/**
 * Linking a Slack or Teams account to the signed-in Noviant user (C8).
 *
 * The bot sends an unknown person a private link to /dashboard/settings/workspace?botLink=<token>.
 * The dashboard (BotsSection) shows what would be linked (POST /api/bots/link/preview) and asks
 * them to confirm; confirming calls this route.
 *
 * POST /api/bots/link  { token }
 *   - the caller must be signed in (any role: everyone may link their own account);
 *   - for Slack, the caller must be an active member of the Noviant workspace the Slack team is
 *     connected to (the token says which);
 *   - the token is consumed atomically (single use, 15-minute expiry);
 *   - an account already linked to someone else is refused (409), never moved.
 * Audited as bots.identity_link. Unlinking: DELETE /api/identities/:id (Profile page).
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { logAudit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { userInWorkspace } from "@/lib/session";
import { errorResponse, successResponse } from "@/lib/api-response";
import { consumeLinkToken, linkBotIdentity, peekLinkToken } from "@/lib/bots/identity";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ token: z.string().min(20).max(200) });

const PROVIDER_LABEL = { slack: "Slack", microsoft: "Microsoft Teams" } as const;

export async function POST(request: NextRequest) {
  try {
    const { user } = await auth();
    const rl = await rateLimit({ key: `bot:link:${user.id}`, limit: 10, windowSec: 600 });
    if (!rl.success) return errorResponse("Too many attempts. Wait a few minutes and try again.", 429);

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("This link is invalid", 400);

    const pending = await peekLinkToken(parsed.data.token);
    if (!pending) return errorResponse("This link has expired or was already used. Ask Noviant again in Slack or Teams for a new one.", 410);

    let workspaceId = user.workspaceId;
    if (pending.workspaceId) {
      const fresh = await prisma.user.findUnique({ where: { id: user.id }, include: { workspace: true, workspaceRole: true } });
      const member = fresh ? await userInWorkspace(fresh, pending.workspaceId) : null;
      if (!member) return errorResponse("You're not a member of the Noviant workspace this Slack workspace is connected to.", 403);
      workspaceId = pending.workspaceId;
    }

    const data = await consumeLinkToken(parsed.data.token);
    if (!data) return errorResponse("This link has expired or was already used. Ask Noviant again in Slack or Teams for a new one.", 410);

    const result = await linkBotIdentity({ userId: user.id, provider: data.provider, externalId: data.externalId, email: data.email });
    if (result === "conflict") {
      return errorResponse(`This ${PROVIDER_LABEL[data.provider]} account is already linked to another Noviant user. They need to remove it from their profile first.`, 409);
    }

    await logAudit({
      workspaceId,
      userId: user.id,
      action: "bots.identity_link",
      details: `Linked a ${PROVIDER_LABEL[data.provider]} account for Noviant in ${PROVIDER_LABEL[data.provider]}`,
      targetType: "external_identity",
      targetId: null,
      metadata: { provider: data.provider, externalId: data.externalId, tenantId: data.tenantId, result },
      request,
    });
    return successResponse({ linked: true, provider: data.provider, displayName: data.displayName });
  } catch (err) {
    if (err instanceof Error && (err.message === "Unauthorized" || err.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("POST /api/bots/link error:", err instanceof Error ? err.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
