import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

function isUnauthorized(error: unknown) {
  return error instanceof Error && error.message === "Unauthorized";
}

function intParam(value: string | null, fallback: number, min: number, max: number) {
  const n = value === null ? NaN : Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * GET /api/notifications?limit=20&offset=0&unread=true
 *
 * Lists the caller's notifications in their workspace: ones addressed to them
 * plus workspace broadcasts (userId null). Newest first.
 */
export async function GET(request: NextRequest) {
  try {
    const { user, workspace } = await auth();
    const params = request.nextUrl.searchParams;
    const limit = intParam(params.get("limit"), DEFAULT_LIMIT, 1, MAX_LIMIT);
    const offset = intParam(params.get("offset"), 0, 0, 100_000);
    const unreadOnly = params.get("unread") === "true";

    const visible = {
      workspaceId: workspace.id,
      OR: [{ userId: user.id }, { userId: null }],
    };
    const where = unreadOnly ? { ...visible, isRead: false } : visible;

    const [notifications, total, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: limit,
        skip: offset,
        select: { id: true, title: true, message: true, iconType: true, isRead: true, link: true, createdAt: true },
      }),
      prisma.notification.count({ where }),
      prisma.notification.count({ where: { ...visible, isRead: false } }),
    ]);

    return successResponse({
      notifications,
      total,
      unreadCount,
      limit,
      offset,
      hasMore: offset + notifications.length < total,
    });
  } catch (error) {
    if (isUnauthorized(error)) return errorResponse("Unauthorized", 401);
    console.error("[Notifications API Error]:", error);
    return errorResponse("Couldn't load notifications. Try again in a moment.", 500);
  }
}

/** PATCH /api/notifications — mark every notification the caller can see as read. */
export async function PATCH() {
  try {
    const { user, workspace } = await auth();

    const result = await prisma.notification.updateMany({
      where: {
        workspaceId: workspace.id,
        OR: [{ userId: user.id }, { userId: null }],
        isRead: false,
      },
      data: { isRead: true },
    });

    return successResponse({ updated: result.count });
  } catch (error) {
    if (isUnauthorized(error)) return errorResponse("Unauthorized", 401);
    console.error("[Notifications API Error]:", error);
    return errorResponse("Couldn't mark notifications as read. Try again in a moment.", 500);
  }
}
