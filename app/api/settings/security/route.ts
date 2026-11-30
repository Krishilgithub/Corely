import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { workspaceRequiresMfa } from "@/lib/mfa";
import { listWorkspaceMembers } from "@/lib/memberships";
import { hasPermission, Permissions } from "@/lib/rbac";
import { identityError, requireIdentityAdmin } from "../sso/shared";

export const dynamic = "force-dynamic";

/**
 * GET /api/settings/security — workspace sign-in policy: "Require two-factor authentication",
 * whether SSO is on/enforced, and (for admins) how many active members have MFA.
 */
export async function GET() {
  try {
    const { user, workspace } = await auth();
    const isAdmin = hasPermission(user.workspaceRole?.permissions, Permissions.SETTINGS_MANAGE);
    const sso = await prisma.ssoConnection.findFirst({
      where: { workspaceId: workspace.id, enabled: true },
      select: { name: true, type: true, enforce: true },
    });
    let mfa: { enrolled: number; total: number } | null = null;
    if (isAdmin) {
      const members = (await listWorkspaceMembers(workspace.id)).filter((m) => m.status === "active");
      mfa = { enrolled: members.filter((m) => m.mfaEnabled).length, total: members.length };
    }
    return successResponse({
      requireMfa: workspaceRequiresMfa(workspace.settings),
      canManage: isAdmin,
      sso: sso ? { name: sso.name, type: sso.type, enforced: sso.enforce } : null,
      mfa,
    });
  } catch (error) {
    return identityError(error, "GET /api/settings/security");
  }
}

const schema = z.object({ requireMfa: z.boolean() });

/**
 * PATCH /api/settings/security { requireMfa } — turns "Require two-factor authentication" on or off.
 * When on, anyone signing in with a password who hasn't set up MFA must enrol before they get in
 * (SSO sign-ins rely on the identity provider's MFA). Turning it on needs the admin to have MFA.
 */
export async function PATCH(request: NextRequest) {
  try {
    const user = await requireIdentityAdmin();
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Invalid request", 400);
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: user.workspaceId }, select: { settings: true } });
    if (parsed.data.requireMfa) {
      const me = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { mfaEnabledAt: true } });
      if (!me.mfaEnabledAt) return errorResponse("Turn on two-factor authentication for your own account first (Profile → Security).", 409);
    }
    const base = ws.settings && typeof ws.settings === "object" && !Array.isArray(ws.settings) ? (ws.settings as Record<string, unknown>) : {};
    await prisma.workspace.update({
      where: { id: user.workspaceId },
      data: { settings: { ...base, requireMfa: parsed.data.requireMfa } as Prisma.InputJsonValue },
    });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: parsed.data.requireMfa ? "security.require_mfa_on" : "security.require_mfa_off",
      details: parsed.data.requireMfa ? "Required two-factor authentication for password sign-in" : "Stopped requiring two-factor authentication",
      targetType: "workspace",
      targetId: user.workspaceId,
      request,
    });
    return successResponse({ requireMfa: parsed.data.requireMfa });
  } catch (error) {
    return identityError(error, "PATCH /api/settings/security");
  }
}
