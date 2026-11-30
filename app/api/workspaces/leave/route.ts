import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { canManageMembers, countMemberManagers, findWorkspaceMember, listUserWorkspaces, removeMembership } from "@/lib/memberships";
import { reissueSessionFor, workspacesError } from "../shared";

export const dynamic = "force-dynamic";

const schema = z.object({ workspaceId: z.string().uuid() });

/**
 * POST /api/workspaces/leave { workspaceId }
 * Leaves a workspace. Refused for your only workspace, when you are its last member manager, or
 * while you still own connected sources there. Leaving the active workspace moves this device to
 * another one.
 */
export async function POST(request: NextRequest) {
  try {
    const { user, session } = await auth();
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Pick a workspace.", 400);
    const target = parsed.data.workspaceId;

    const mine = await listUserWorkspaces(user.id);
    if (!mine.some((w) => w.id === target)) return errorResponse("You're not a member of that workspace.", 404);
    if (mine.length <= 1) return errorResponse("This is your only workspace, so you can't leave it.", 409);

    const me = await findWorkspaceMember(target, user.id);
    if (me && canManageMembers(me) && (await countMemberManagers(target)) <= 1) {
      return errorResponse("You're the last person who can manage members there. Make someone else an admin first.", 409);
    }
    const sources = await prisma.source.count({ where: { userId: user.id, workspaceId: target } });
    if (sources > 0) return errorResponse(`You connected ${sources} source${sources === 1 ? "" : "s"} there. Disconnect ${sources === 1 ? "it" : "them"} first.`, 409);

    const leavingActive = target === user.workspaceId;
    const name = mine.find((w) => w.id === target)?.name ?? "the workspace";
    await removeMembership(target, user.id);
    await logAudit({
      workspaceId: target,
      userId: user.id,
      action: "member.leave",
      details: `${user.email} left ${name}`,
      targetType: "user",
      targetId: user.id,
      request,
    });

    let activeWorkspaceId = user.workspaceId;
    if (leavingActive) {
      const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { workspaceId: true } });
      activeWorkspaceId = fresh.workspaceId;
      await reissueSessionFor(session, user, activeWorkspaceId, request.headers);
    }
    return successResponse({ left: true, activeWorkspaceId });
  } catch (error) {
    return workspacesError(error, "POST /api/workspaces/leave");
  }
}
