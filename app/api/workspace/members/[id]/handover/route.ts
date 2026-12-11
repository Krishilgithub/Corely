import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { findWorkspaceMember } from "@/lib/memberships";
import { initialsOf } from "@/lib/workflows/save";
import { authErrorStatus } from "../../helpers";

export const dynamic = "force-dynamic";

/**
 * GET /api/workspace/members/:id/handover
 * What this person owns in the workspace, so an admin can hand it over before deactivating or
 * removing them: automations (scheduled ones run as their owner) and the sources they connected
 * (those use the person's own sign-in, so they can't be moved, only reconnected by someone else).
 * Needs teams:manage, like the other member changes.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const currentUser = await requirePermission(Permissions.TEAMS_MANAGE);
    const workspaceId = currentUser.workspaceId;
    const target = await findWorkspaceMember(workspaceId, id);
    if (!target) return errorResponse("Member not found", 404);

    const [automations, sources] = await Promise.all([
      prisma.workflow.findMany({
        where: { workspaceId, createdById: target.userId },
        orderBy: { title: "asc" },
        select: { id: true, title: true, enabled: true },
      }),
      prisma.source.findMany({
        where: { workspaceId, userId: target.userId },
        orderBy: { name: "asc" },
        select: { id: true, name: true, type: true, status: true },
      }),
    ]);
    return successResponse({ automations, sources });
  } catch (error) {
    const known = authErrorStatus(error);
    if (known) return errorResponse(known.message, known.status);
    console.error("GET /api/workspace/members/[id]/handover error:", (error as Error)?.message);
    return errorResponse("Internal Server Error", 500);
  }
}

const postSchema = z.object({ toUserId: z.guid("Pick who takes over") });

/**
 * POST /api/workspace/members/:id/handover  { toUserId }
 * Makes another active member the owner of every automation this person owns. Scheduled and
 * event runs then act as the new owner. Logged in the audit log.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const currentUser = await requirePermission(Permissions.TEAMS_MANAGE);
    const workspaceId = currentUser.workspaceId;

    const parsed = postSchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid request", 400);
    const { toUserId } = parsed.data;
    if (toUserId === id) return errorResponse("Pick someone else to take over", 400);

    const [target, recipient] = await Promise.all([findWorkspaceMember(workspaceId, id), findWorkspaceMember(workspaceId, toUserId)]);
    if (!target) return errorResponse("Member not found", 404);
    if (!recipient || recipient.status !== "active") return errorResponse("The new owner must be an active member of this workspace", 400);

    const moved = await prisma.workflow.updateMany({
      where: { workspaceId, createdById: target.userId },
      data: {
        createdById: recipient.userId,
        ownerName: recipient.name || recipient.email,
        owner: initialsOf(recipient.name, recipient.email),
      },
    });

    if (moved.count > 0) {
      await logAudit({
        workspaceId,
        userId: currentUser.id,
        action: "member.handover",
        details: `Handed ${moved.count} ${moved.count === 1 ? "automation" : "automations"} from ${target.email} to ${recipient.email}`,
        targetType: "user",
        targetId: target.userId,
        metadata: { toUserId: recipient.userId, automations: moved.count },
        request: req,
      });
    }
    return successResponse({ automations: moved.count, toUserId: recipient.userId });
  } catch (error) {
    const known = authErrorStatus(error);
    if (known) return errorResponse(known.message, known.status);
    console.error("POST /api/workspace/members/[id]/handover error:", (error as Error)?.message);
    return errorResponse("Internal Server Error", 500);
  }
}
