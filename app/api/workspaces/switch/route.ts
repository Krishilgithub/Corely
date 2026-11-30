import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { workspaceRequiresMfa } from "@/lib/mfa";
import { rememberLastWorkspace } from "@/lib/memberships";
import { userInWorkspace } from "@/lib/session";
import { isBreakGlassAdmin, ssoEnforcementFor } from "@/lib/sso/connections";
import { reissueSessionFor, workspacesError } from "../shared";

export const dynamic = "force-dynamic";

const schema = z.object({ workspaceId: z.string().uuid() });

/**
 * POST /api/workspaces/switch { workspaceId }
 * Moves this device into another workspace the caller is an active member of: the session is
 * re-issued for that workspace, so every route acts there with the caller's role in it.
 * Refused (with the reason) when that workspace requires MFA the caller hasn't set up, or enforces
 * SSO for the caller's email domain (they're sent through SSO instead).
 */
export async function POST(request: NextRequest) {
  try {
    const { user, session } = await auth();
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Pick a workspace.", 400);
    const target = parsed.data.workspaceId;
    if (target === user.workspaceId) return successResponse({ switched: false, workspaceId: target });

    const base = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, include: { workspace: true, workspaceRole: true } });
    const inTarget = await userInWorkspace(base, target);
    if (!inTarget) return errorResponse("You're not a member of that workspace.", 403);

    if (workspaceRequiresMfa(inTarget.workspace.settings) && !base.mfaEnabledAt && !session?.mfaVerified) {
      return errorResponse(`${inTarget.workspace.name} requires two-factor authentication. Turn it on in your profile first.`, 409);
    }
    const enforced = await ssoEnforcementFor(user.email);
    if (enforced?.workspaceId === target && !(await isBreakGlassAdmin(user.id, target))) {
      return Response.json(
        {
          success: false,
          error: `${inTarget.workspace.name} signs in with single sign-on.`,
          code: "sso_required",
          ssoUrl: `/api/auth/sso/start?connection=${enforced.connection.id}&email=${encodeURIComponent(user.email)}`,
          version: "v1",
        },
        { status: 409 }
      );
    }

    await reissueSessionFor(session, user, target, request.headers);
    await rememberLastWorkspace(user.id, target, base.preferences);
    await logAudit({
      workspaceId: target,
      userId: user.id,
      action: "workspace.switch",
      details: `Switched into ${inTarget.workspace.name}`,
      targetType: "workspace",
      targetId: target,
      metadata: { from: user.workspaceId },
      request,
    });
    return successResponse({ switched: true, workspaceId: target });
  } catch (error) {
    return workspacesError(error, "POST /api/workspaces/switch");
  }
}
