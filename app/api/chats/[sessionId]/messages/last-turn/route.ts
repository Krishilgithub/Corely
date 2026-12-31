/**
 * DELETE /api/chats/[sessionId]/messages/last-turn
 *
 * Removes the newest question in a conversation and everything after it (its
 * answer, if one was saved). Ask Noviant calls this before "Regenerate" so the
 * old answer neither stays in the history nor feeds the next answer's context.
 * Only the conversation's owner may do this (lib/chat-access.ts).
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { findWritableChat } from "@/lib/chat-access";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const { sessionId } = await params;

  try {
    const { user } = await auth();
    const session = await findWritableChat(user, sessionId);
    if (!session) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const lastQuestion = await prisma.chatMessage.findFirst({
      where: { sessionId, sender: "user" },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    if (!lastQuestion) {
      return NextResponse.json({ deleted: 0 });
    }

    const { count } = await prisma.chatMessage.deleteMany({
      where: { sessionId, createdAt: { gte: lastQuestion.createdAt } },
    });

    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "chat.message_delete", targetType: "chat", targetId: session.id, details: JSON.stringify({ messages: count }), request: _request });
    return NextResponse.json({ deleted: count });
  } catch (err) {
    if (err instanceof Error && (err.message === "Unauthorized" || err.message === "User not found")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error(`[DELETE /api/chats/${sessionId}/messages/last-turn] Error:`, err);
    return NextResponse.json({ error: "Failed to remove the last answer" }, { status: 500 });
  }
}
