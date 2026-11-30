/**
 * POST /api/chats/[sessionId]/messages/[messageId]/feedback
 * Body: { feedback: 'positive' | 'negative' | null, reason?: string }
 * Anyone who may read the conversation (its owner, or anyone when it is shared) can rate answers.
 *
 * Learning loop: the rating is stored with its reason (ChatMessage.feedbackReason) and a
 * `chat.feedback` event recomputes the feedbackScore of the documents the answer cited
 * (lib/memory/feedback.ts), which retrieval can use through feedbackBoost().
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { z } from "zod";
import { chatReadWhere } from "@/lib/chat-access";
import { emitEvent } from "@/lib/events";

export const dynamic = "force-dynamic";


const bodySchema = z.object({
  feedback: z.union([z.literal("positive"), z.literal("negative"), z.null()]),
  reason: z.string().trim().max(500).nullable().optional(),
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string; messageId: string }> }
) {
  const { sessionId, messageId } = await params;

  try {
    const { user } = await auth();
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid feedback value" }, { status: 400 });
    }
    const { feedback } = parsed.data;
    // A cleared rating clears its reason too.
    const reason = feedback === null ? null : parsed.data.reason?.replace(/[\u0000-\u001f]+/g, " ").trim() || null;

    // Client-only ids (not saved yet) are not UUIDs, so treat them as not found.
    if (!z.string().uuid().safeParse(messageId).success || !z.string().uuid().safeParse(sessionId).success) {
      return NextResponse.json({ error: "Message not found in this session" }, { status: 404 });
    }

    // The message must be an answer in a conversation the caller may read.
    const message = await prisma.chatMessage.findFirst({
      where: { id: messageId, sessionId, sender: "corely", session: chatReadWhere(user) },
      select: { id: true, feedback: true, feedbackReason: true },
    });

    if (!message) {
      return NextResponse.json({ error: "Message not found in this session" }, { status: 404 });
    }

    const updatedMessage = await prisma.chatMessage.update({
      where: { id: messageId },
      data: { feedback, feedbackReason: reason },
      select: { id: true, feedback: true, feedbackReason: true },
    });

    if (message.feedback !== feedback || message.feedbackReason !== reason) {
      await emitEvent("chat.feedback", { messageId, sessionId, feedback, reason }, { workspaceId: user.workspaceId });
    }

    return NextResponse.json(updatedMessage);
  } catch (err) {
    if (err instanceof Error && (err.message === "Unauthorized" || err.message === "User not found")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error(`[POST /api/chats/${sessionId}/messages/${messageId}/feedback] Error:`, err instanceof Error ? err.message : "error");
    return NextResponse.json({ error: "Failed to update feedback" }, { status: 500 });
  }
}
