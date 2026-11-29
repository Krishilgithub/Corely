import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** PATCH /api/notifications/:id/read — mark one notification the caller can see as read. */
export async function PATCH(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { user, workspace } = await auth();
    if (!UUID_RE.test(id)) return errorResponse("Notification not found", 404);

    // Only the caller's own notifications and workspace broadcasts can be changed.
    const result = await prisma.notification.updateMany({
      where: {
        id,
        workspaceId: workspace.id,
        OR: [{ userId: user.id }, { userId: null }],
      },
      data: { isRead: true },
    });

    if (result.count === 0) return errorResponse("Notification not found", 404);
    return successResponse({ id, isRead: true });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("[Notifications API Error]:", error);
    return errorResponse("Couldn't update the notification. Try again in a moment.", 500);
  }
}
