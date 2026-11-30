/**
 * GET    /api/chats/[sessionId]   A conversation the caller may read (their own, or shared).
 * PATCH  /api/chats/[sessionId]   Body: { title?, visibility?: "private" | "workspace" }
 *                                 Rename (owner) and share/unshare with the workspace (owner only).
 * DELETE /api/chats/[sessionId]   Owner only.
 *
 * Rules live in lib/chat-access.ts. A conversation the caller may not read is "not found".
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { z } from "zod";
import { getVisibleSourceIds } from "@/lib/source-access";
import { chatPermissionsFor, findReadableChat, findWritableChat } from "@/lib/chat-access";
import { readableCitedDocuments, redactCitations } from "../redact";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

function authError(err: unknown) {
  if (err instanceof Error && (err.message === "Unauthorized" || err.message === "User not found")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}

const notFound = () => NextResponse.json({ error: "Session not found" }, { status: 404 });

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const { sessionId } = await params;

  try {
    const { user } = await auth();
    const chat = await findReadableChat(user, sessionId);
    if (!chat) return notFound();

    const [messages, owner] = await Promise.all([
      prisma.chatMessage.findMany({ where: { sessionId: chat.id }, orderBy: { createdAt: "asc" } }),
      chat.userId ? prisma.user.findUnique({ where: { id: chat.userId }, select: { name: true, email: true } }) : null,
    ]);

    // A shared conversation can cite sources the reader may not open. Those citations keep
    // only their type and score: no title, link, snippet or document id.
    // Per-document ACLs too: a restricted file in a readable source stays hidden.
    const [visibleIds, readableDocs] = await Promise.all([getVisibleSourceIds(user), readableCitedDocuments(user, messages)]);
    const visible = new Set(visibleIds);
    const { userId, ...session } = chat;
    const perms = chatPermissionsFor(user, { userId });

    return NextResponse.json({
      ...session,
      ownerName: owner?.name || owner?.email || null,
      ...perms,
      messages: messages.map((m) => ({ ...m, sources: redactCitations(m.sources, visible, perms.isOwner, readableDocs) })),
    });
  } catch (err) {
    const unauthorized = authError(err);
    if (unauthorized) return unauthorized;
    console.error(`[GET /api/chats/${sessionId}] Error:`, err);
    return NextResponse.json({ error: "Failed to fetch conversation details" }, { status: 500 });
  }
}

const patchSchema = z
  .object({
    title: z.string().trim().min(1, "Enter a name for the conversation").max(120, "Keep the name under 120 characters").optional(),
    visibility: z.enum(["private", "workspace"]).optional(),
  })
  .refine((b) => b.title !== undefined || b.visibility !== undefined, "Nothing to change");

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const { sessionId } = await params;

  try {
    const { user } = await auth();
    const body = await request.json().catch(() => ({}));
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });
    }

    const chat = await findWritableChat(user, sessionId);
    if (!chat) {
      // Readers of a shared conversation get a clear "no", everyone else "not found".
      const readable = await findReadableChat(user, sessionId);
      if (readable) return NextResponse.json({ error: "Only the person who started this conversation can change it" }, { status: 403 });
      return notFound();
    }
    // Sharing is the owner's decision; an ownerless legacy conversation can't be shared.
    if (parsed.data.visibility !== undefined && chat.userId !== user.id) {
      return NextResponse.json({ error: "Only the person who started this conversation can share it" }, { status: 403 });
    }

    const updated = await prisma.chatSession.update({
      where: { id: chat.id },
      data: {
        ...(parsed.data.title !== undefined && { title: parsed.data.title }),
        ...(parsed.data.visibility !== undefined && { visibility: parsed.data.visibility }),
      },
      select: { id: true, title: true, visibility: true, userId: true },
    });

    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: parsed.data.visibility !== undefined ? "chat.share" : "chat.update",
      targetType: "chat",
      targetId: chat.id,
      details: JSON.stringify(parsed.data.visibility !== undefined ? { visibility: parsed.data.visibility } : { renamed: true }),
      request,
    });
    const { userId, ...rest } = updated;
    return NextResponse.json({ ...rest, ...chatPermissionsFor(user, { userId }) });
  } catch (err) {
    const unauthorized = authError(err);
    if (unauthorized) return unauthorized;
    console.error(`[PATCH /api/chats/${sessionId}] Error:`, err);
    return NextResponse.json({ error: "Failed to update conversation" }, { status: 500 });
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const { sessionId } = await params;

  try {
    const { user } = await auth();
    const chat = await findWritableChat(user, sessionId);
    if (!chat) {
      const readable = await findReadableChat(user, sessionId);
      if (readable) return NextResponse.json({ error: "Only the person who started this conversation can delete it" }, { status: 403 });
      return notFound();
    }

    await prisma.chatSession.delete({ where: { id: chat.id } });
    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "chat.delete", targetType: "chat", targetId: chat.id, details: JSON.stringify({}), request: _request });
    return NextResponse.json({ message: "Conversation deleted successfully" });
  } catch (err) {
    const unauthorized = authError(err);
    if (unauthorized) return unauthorized;
    console.error(`[DELETE /api/chats/${sessionId}] Error:`, err);
    return NextResponse.json({ error: "Failed to delete conversation" }, { status: 500 });
  }
}
