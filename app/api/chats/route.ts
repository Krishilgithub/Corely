import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { z } from "zod";

export const dynamic = "force-dynamic";

const createChatSchema = z.object({
  title: z.string().trim().max(200).optional(),
});

const DEFAULT_PAGE_SIZE = 30;
const MAX_PAGE_SIZE = 100;

/**
 * GET /api/chats?limit=30&cursor=<sessionId>&q=<title search>
 * Newest first. Returns { sessions, nextCursor, hasMore }; pass nextCursor back
 * as `cursor` for the next page.
 */
export async function GET(request: NextRequest) {
  try {
    const { workspace } = await auth();

    const params = request.nextUrl.searchParams;
    const rawLimit = Number.parseInt(params.get("limit") ?? "", 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;
    const cursorParam = params.get("cursor");
    const cursor = cursorParam && z.string().uuid().safeParse(cursorParam).success ? cursorParam : null;
    const q = params.get("q")?.trim().slice(0, 200) || "";

    const where = {
      workspaceId: workspace.id,
      ...(q ? { title: { contains: q, mode: "insensitive" as const } } : {}),
    };

    // A cursor from another workspace (or a deleted session) just starts from the top.
    const cursorValid = cursor
      ? !!(await prisma.chatSession.findFirst({ where: { id: cursor, workspaceId: workspace.id }, select: { id: true } }))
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
      },
    });

    const hasMore = rows.length > limit;
    const sessions = hasMore ? rows.slice(0, limit) : rows;

    return successResponse({
      sessions,
      hasMore,
      nextCursor: hasMore ? sessions[sessions.length - 1].id : null,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("[GET /api/chats] Error:", error);
    return errorResponse("Failed to fetch conversations", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const { workspace } = await auth();

    const body = await request.json().catch(() => ({}));
    const result = createChatSchema.safeParse(body);

    if (!result.success) {
      return errorResponse("Invalid payload", 400);
    }

    const session = await prisma.chatSession.create({
      data: {
        workspaceId: workspace.id,
        title: result.data.title || "New Conversation",
      },
    });

    return successResponse(session);
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("[POST /api/chats] Error:", error);
    return errorResponse("Failed to create conversation", 500);
  }
}
