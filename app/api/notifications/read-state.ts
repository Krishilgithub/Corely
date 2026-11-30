import type { Prisma } from "@prisma/client";
import { errorResponse } from "@/lib/api-response";

/**
 * Per-person read state (ENT-28).
 *
 * A notification counts as read for a person when they have a NotificationRead row for it.
 * The old shared `isRead` flag is still honoured for rows written before per-person reads
 * existed, so nothing that was already read turns unread again. New reads never set it, so a
 * broadcast one person opens stays unread for everyone else.
 */

/** Notifications a user may see: addressed to them, or broadcast to their workspace. */
export function visibleNotificationsWhere(user: { id: string; workspaceId: string }): Prisma.NotificationWhereInput {
  return { workspaceId: user.workspaceId, OR: [{ userId: user.id }, { userId: null }] };
}

/** Notifications this user has not read yet. */
export function unreadWhere(userId: string): Prisma.NotificationWhereInput {
  return { isRead: false, reads: { none: { userId } } };
}

export function notificationsRouteError(error: unknown, message: string) {
  if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) {
    return errorResponse("Unauthorized", 401);
  }
  console.error("[Notifications API Error]:", error);
  return errorResponse(message, 500);
}
