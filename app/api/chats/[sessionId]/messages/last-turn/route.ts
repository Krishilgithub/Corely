/**
 * DELETE /api/chats/[sessionId]/messages/last-turn
 *
 * Removes the newest question in a conversation and everything after it (its
 * answer, if one was saved). Ask Corely calls this before "Regenerate" so the
 * old answer neither stays in the history nor feeds the next answer's context.
 * Only works on sessions in the signed-in user's workspace.
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { z } from "zod";

export const dynamic = "force-dynamic";

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const { sessionId } = await params;

  try {
    const { workspace } = await auth();
    if (!z.string().uuid().safeParse(sessionId).success) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const session = await prisma.chatSession.findFirst({
      where: { id: sessionId, workspaceId: workspace.id },
      select: { id: true },
    });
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

    return NextResponse.json({ deleted: count });
  } catch (err) {
    if (err instanceof Error && (err.message === "Unauthorized" || err.message === "User not found")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error(`[DELETE /api/chats/${sessionId}/messages/last-turn] Error:`, err);
    return NextResponse.json({ error: "Failed to remove the last answer" }, { status: 500 });
  }
}
