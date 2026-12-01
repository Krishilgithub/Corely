import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { chatPermissionsFor, chatReadWhere } from "@/lib/chat-access";
import { z } from "zod";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

const createChatSchema = z.object({
  title: z.string().trim().max(200).optional(),
});

const DEFAULT_PAGE_SIZE = 30;
const MAX_PAGE_SIZE = 100;

function routeError(error: unknown, label: string, fallback: string) {
  if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) {
    return errorResponse("Unauthorized", 401);
  }
  console.error(`[${label}] Error:`, error);
  return errorResponse(fallback, 500);
}

/**
 * GET /api/chats?limit=30&cursor=<sessionId>&q=<title search>&scope=all|mine|shared
 * The caller's own conversations plus ones colleagues shared with the workspace, newest
 * first. Returns { sessions, nextCursor, hasMore }; pass nextCursor back as `cursor`.
 */
export async function GET(request: NextRequest) {
  try {
    const { user } = await auth();

    const params = request.nextUrl.searchParams;
    const rawLimit = Number.parseInt(params.get("limit") ?? "", 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;
    const cursorParam = params.get("cursor");
    const cursor = cursorParam && z.string().uuid().safeParse(cursorParam).success ? cursorParam : null;
    const q = params.get("q")?.trim().slice(0, 200) || "";
    const scope = params.get("scope");

    const and: Prisma.ChatSessionWhereInput[] = [chatReadWhere(user)];
    if (scope === "mine") and.push({ userId: user.id });
    if (scope === "shared") and.push({ userId: { not: user.id } });
    if (q) and.push({ title: { contains: q, mode: "insensitive" } });
    const where: Prisma.ChatSessionWhereInput = { AND: and };

    // A cursor the caller can't read (another workspace, a deleted session) starts from the top.
    const cursorValid = cursor
      ? !!(await prisma.chatSession.findFirst({ where: { AND: [{ id: cursor }, where] }, select: { id: true } }))
      : false;

    const rows = await prisma.chatSession.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(cursorValid && cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        title: true,
        createdAt: true,
        updatedAt: true,
        userId: true,
        visibility: true,
        channel: true,
        user: { select: { name: true, email: true } },
      },
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const sessions = page.map(({ userId, user: owner, ...s }) => ({
      ...s,
      ownerName: owner?.name || owner?.email || null,
      ...chatPermissionsFor(user, { userId }),
    }));

    return successResponse({
      sessions,
      hasMore,
      nextCursor: hasMore ? page[page.length - 1].id : null,
    });
  } catch (error) {
    return routeError(error, "GET /api/chats", "Failed to fetch conversations");
  }
}

/** POST /api/chats — start a private conversation owned by the caller. */
export async function POST(request: NextRequest) {
  try {
    const { user } = await auth();

    const body = await request.json().catch(() => ({}));
    const result = createChatSchema.safeParse(body);
    if (!result.success) {
      return errorResponse("Invalid payload", 400);
    }

    const session = await prisma.chatSession.create({
      data: {
        workspaceId: user.workspaceId,
        userId: user.id,
        visibility: "private",
        title: result.data.title || "New Conversation",
      },
      select: { id: true, title: true, createdAt: true, updatedAt: true, visibility: true },
    });

    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "chat.create", targetType: "chat", targetId: session.id, details: JSON.stringify({}), request });
    return successResponse({ ...session, isOwner: true, canManage: true, canShare: true });
  } catch (error) {
    return routeError(error, "POST /api/chats", "Failed to create conversation");
  }
}
