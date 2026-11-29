import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse } from "@/lib/api-response";
import { sanitizeNotificationText } from "./sanitize";
import { notificationsRouteError, unreadWhere, visibleNotificationsWhere } from "./read-state";

export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

function intParam(value: string | null, fallback: number, min: number, max: number) {
  const n = value === null ? NaN : Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * GET /api/notifications?limit=20&offset=0&unread=true
 *
 * Lists the caller's notifications in their workspace: ones addressed to them plus
 * workspace broadcasts (userId null). Newest first. Read state is per person
 * (NotificationRead), so a broadcast one person read stays unread for everyone else.
 */
export async function GET(request: NextRequest) {
  try {
    const { user } = await auth();
    const params = request.nextUrl.searchParams;
    const limit = intParam(params.get("limit"), DEFAULT_LIMIT, 1, MAX_LIMIT);
    const offset = intParam(params.get("offset"), 0, 0, 100_000);
    const unreadOnly = params.get("unread") === "true";

    const visible = visibleNotificationsWhere(user);
    const unread: Prisma.NotificationWhereInput = { AND: [visible, unreadWhere(user.id)] };
    const where = unreadOnly ? unread : visible;

    const [rows, total, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: limit,
        skip: offset,
        select: {
          id: true,
          title: true,
          message: true,
          iconType: true,
          isRead: true,
          link: true,
          createdAt: true,
          userId: true,
          reads: { where: { userId: user.id }, select: { readAt: true } },
        },
      }),
      prisma.notification.count({ where }),
      prisma.notification.count({ where: unread }),
    ]);

    const notifications = rows.map((n) => ({
      id: n.id,
      title: sanitizeNotificationText(n.title),
      message: sanitizeNotificationText(n.message),
      iconType: n.iconType,
      // Only in-app links: an external link in a notification is never followed.
      link: n.link && n.link.startsWith("/") && !n.link.startsWith("//") ? n.link : null,
      createdAt: n.createdAt,
      isRead: n.reads.length > 0 || n.isRead,
      broadcast: n.userId === null,
    }));

    return successResponse({
      notifications,
      total,
      unreadCount,
      limit,
      offset,
      hasMore: offset + notifications.length < total,
    });
  } catch (error) {
    return notificationsRouteError(error, "Couldn't load notifications. Try again in a moment.");
  }
}

/** PATCH /api/notifications — mark every notification the caller can see as read, for the caller only. */
export async function PATCH() {
  try {
    const { user } = await auth();

    const unread = await prisma.notification.findMany({
      where: { AND: [visibleNotificationsWhere(user), unreadWhere(user.id)] },
      select: { id: true },
    });
    if (unread.length === 0) return successResponse({ updated: 0 });

    await prisma.notificationRead.createMany({
      data: unread.map((n) => ({ userId: user.id, notificationId: n.id })),
      skipDuplicates: true,
    });

    return successResponse({ updated: unread.length });
  } catch (error) {
    return notificationsRouteError(error, "Couldn't mark notifications as read. Try again in a moment.");
  }
}
