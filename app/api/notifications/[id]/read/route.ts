import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { notificationsRouteError, visibleNotificationsWhere } from "../../read-state";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PATCH /api/notifications/:id/read — mark one notification the caller can see as read,
 * for the caller only (a broadcast stays unread for everyone else).
 */
export async function PATCH(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { user } = await auth();
    if (!UUID_RE.test(id)) return errorResponse("Notification not found", 404);

    const notification = await prisma.notification.findFirst({
      where: { AND: [{ id }, visibleNotificationsWhere(user)] },
      select: { id: true },
    });
    if (!notification) return errorResponse("Notification not found", 404);

    await prisma.notificationRead.upsert({
      where: { userId_notificationId: { userId: user.id, notificationId: id } },
      create: { userId: user.id, notificationId: id },
      update: {},
    });

    return successResponse({ id, isRead: true });
  } catch (error) {
    return notificationsRouteError(error, "Couldn't update the notification. Try again in a moment.");
  }
}
