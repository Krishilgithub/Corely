import { NextRequest } from "next/server";
import { z } from "zod";
import { auth, requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { authFailure } from "@/lib/compliance/http";
import {
  DELETION_GRACE_DAYS,
  WorkspaceDeletionError,
  cancelWorkspaceDeletion,
  requestWorkspaceDeletion,
} from "@/lib/compliance/workspace-deletion";

export const dynamic = "force-dynamic";

/** GET: deletion status of the current workspace (any member sees it). */
export async function GET() {
  try {
    const { user } = await auth();
    const ws = await prisma.workspace.findUnique({
      where: { id: user.workspaceId },
      select: { name: true, deletionRequestedAt: true, deletionScheduledFor: true },
    });
    return successResponse({
      workspaceName: ws?.name ?? "",
      deletionRequestedAt: ws?.deletionRequestedAt ?? null,
      deletionScheduledFor: ws?.deletionScheduledFor ?? null,
      graceDays: DELETION_GRACE_DAYS,
    });
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    console.error("GET /api/workspace-deletion error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}

const requestSchema = z.object({ confirmName: z.string().max(200) });

/** POST { confirmName } (settings:manage): schedule deletion after the grace period. */
export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.SETTINGS_MANAGE);
    const parsed = requestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Type the workspace name to confirm.", 400);
    const result = await requestWorkspaceDeletion({
      workspaceId: user.workspaceId,
      userId: user.id,
      confirmName: parsed.data.confirmName,
      request,
    });
    return successResponse(result);
  } catch (error) {
    if (error instanceof WorkspaceDeletionError) return errorResponse(error.message, error.status);
    const denied = authFailure(error, "Only workspace admins can delete the workspace.");
    if (denied) return denied;
    console.error("POST /api/workspace-deletion error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}

/** DELETE (settings:manage): cancel a scheduled deletion. */
export async function DELETE(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.SETTINGS_MANAGE);
    await cancelWorkspaceDeletion({ workspaceId: user.workspaceId, userId: user.id, request });
    return successResponse({ cancelled: true });
  } catch (error) {
    if (error instanceof WorkspaceDeletionError) return errorResponse(error.message, error.status);
    const denied = authFailure(error, "Only workspace admins can cancel deletion.");
    if (denied) return denied;
    console.error("DELETE /api/workspace-deletion error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
