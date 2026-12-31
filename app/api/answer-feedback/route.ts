import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { authFailure } from "@/lib/compliance/http";
import { chatReadWhere } from "@/lib/chat-access";

export const dynamic = "force-dynamic";

const RATINGS = ["positive", "negative"] as const;
type Rating = (typeof RATINGS)[number];

/**
 * GET /api/answer-feedback (settings:manage)
 * Rated Ask Noviant answers in the caller's workspace, newest answer first, so admins can review
 * what people liked and what they asked to improve (the answer quality loop).
 * Query: rating ("positive" | "negative", default both), notes=1 (only ratings with a note),
 * limit (1-50, default 20), offset.
 *
 * Returns the totals per rating, and per item: the rating, the note, when the answer was given,
 * and the conversation. The question asked is only included when the caller may read
 * that conversation (theirs, or shared with the workspace): a private conversation's note is
 * shown, its content is not.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await requirePermission(Permissions.SETTINGS_MANAGE);
    const { searchParams } = new URL(req.url);

    const ratingParam = searchParams.get("rating");
    const rating: Rating | null = RATINGS.includes(ratingParam as Rating) ? (ratingParam as Rating) : null;
    const notesOnly = searchParams.get("notes") === "1";
    const toInt = (v: string | null, fallback: number) => {
      const n = parseInt(v ?? "", 10);
      return Number.isFinite(n) ? n : fallback;
    };
    const limit = Math.min(50, Math.max(1, toInt(searchParams.get("limit"), 20)));
    const offset = Math.max(0, toInt(searchParams.get("offset"), 0));

    const rated: Prisma.ChatMessageWhereInput = {
      sender: "corely",
      feedback: { in: [...RATINGS] },
      session: { workspaceId: user.workspaceId },
    };
    const where: Prisma.ChatMessageWhereInput = {
      ...rated,
      ...(rating ? { feedback: rating } : {}),
      ...(notesOnly ? { feedbackReason: { not: null } } : {}),
    };

    const [rows, total, counts, withNotes] = await Promise.all([
      prisma.chatMessage.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: offset,
        take: limit,
        select: {
          id: true,
          feedback: true,
          feedbackReason: true,
          createdAt: true,
          sessionId: true,
          session: { select: { title: true } },
        },
      }),
      prisma.chatMessage.count({ where }),
      prisma.chatMessage.groupBy({ by: ["feedback"], where: rated, _count: { _all: true } }),
      prisma.chatMessage.count({ where: { ...rated, feedbackReason: { not: null } } }),
    ]);

    // Which of these conversations the caller may read, and the question asked before each answer.
    const sessionIds = [...new Set(rows.map((r) => r.sessionId))];
    const readable = new Set(
      sessionIds.length
        ? (
            await prisma.chatSession.findMany({
              where: { AND: [{ id: { in: sessionIds } }, chatReadWhere(user)] },
              select: { id: true },
            })
          ).map((s) => s.id)
        : []
    );
    const questions = await Promise.all(
      rows.map((r) =>
        readable.has(r.sessionId)
          ? prisma.chatMessage.findFirst({
              where: { sessionId: r.sessionId, sender: "user", createdAt: { lte: r.createdAt } },
              orderBy: { createdAt: "desc" },
              select: { text: true },
            })
          : null
      )
    );

    const countOf = (r: Rating) => counts.find((c) => c.feedback === r)?._count._all ?? 0;

    return successResponse({
      totals: { positive: countOf("positive"), negative: countOf("negative"), withNotes },
      total,
      items: rows.map((r, i) => {
        const canRead = readable.has(r.sessionId);
        return {
          id: r.id,
          rating: r.feedback as Rating,
          note: r.feedbackReason,
          answeredAt: r.createdAt.toISOString(),
          sessionId: r.sessionId,
          canOpen: canRead,
          title: canRead ? r.session.title : null,
          question: canRead ? questions[i]?.text ?? null : null,
        };
      }),
    });
  } catch (error) {
    const denied = authFailure(error, "Only people who manage workspace settings can review answer feedback.");
    if (denied) return denied;
    console.error("[GET /api/answer-feedback] Error:", error instanceof Error ? error.message : "error");
    return errorResponse("Couldn't load answer feedback.", 500);
  }
}
