/**
 * GET /api/chats/[sessionId]
 * PATCH /api/chats/[sessionId]   Body: { title }  (rename)
 * DELETE /api/chats/[sessionId]
 *
 * All only work on sessions in the signed-in user's workspace.
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { z } from "zod";
import { getVisibleSourceIds } from "@/lib/source-access";

export const dynamic = "force-dynamic";

// Session ids are UUIDs. Anything else (for example a broken shared link) is "not found".
const isUuid = (id: string) => z.string().uuid().safeParse(id).success;

function authError(err: unknown) {
  if (err instanceof Error && (err.message === "Unauthorized" || err.message === "User not found")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const { sessionId } = await params;

  try {
    const { user, workspace } = await auth();
    if (!isUuid(sessionId)) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const session = await prisma.chatSession.findFirst({
      where: { id: sessionId, workspaceId: workspace.id },
      include: {
        messages: {
          orderBy: { createdAt: "asc" },
        },
      },
    });

    if (!session) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    // Conversations are shared across the workspace, but a citation's quoted
    // passage is only shown to people who can read that source themselves.
    const visible = new Set(await getVisibleSourceIds(user));
    const messages = session.messages.map((m) => {
      if (!Array.isArray(m.sources)) return m;
      const sources = m.sources.map((src) => {
        if (!src || typeof src !== "object" || Array.isArray(src)) return src;
        const s = src as Record<string, unknown>;
        if (!("snippet" in s)) return s;
        if (typeof s.sourceId === "string" && visible.has(s.sourceId)) return s;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { snippet: _snippet, ...rest } = s;
        return rest;
      });
      return { ...m, sources };
    });

    return NextResponse.json({ ...session, messages });
  } catch (err) {
    const unauthorized = authError(err);
    if (unauthorized) return unauthorized;
    const msg = (err as Error)?.message || "Failed to fetch conversation details";
    console.error(`[GET /api/chats/${sessionId}] Error:`, err);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

const renameSchema = z.object({
  title: z.string().trim().min(1, "Enter a name for the conversation").max(120, "Keep the name under 120 characters"),
});

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const { sessionId } = await params;

  try {
    const { workspace } = await auth();
    if (!isUuid(sessionId)) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = renameSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid name" }, { status: 400 });
    }

    // updateMany with the workspace filter so a session from another workspace is never touched.
    const updated = await prisma.chatSession.updateMany({
      where: { id: sessionId, workspaceId: workspace.id },
      data: { title: parsed.data.title },
    });
    if (updated.count === 0) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    return NextResponse.json({ id: sessionId, title: parsed.data.title });
  } catch (err) {
    const unauthorized = authError(err);
    if (unauthorized) return unauthorized;
    console.error(`[PATCH /api/chats/${sessionId}] Error:`, err);
    return NextResponse.json({ error: "Failed to rename conversation" }, { status: 500 });
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const { sessionId } = await params;

  try {
    const { workspace } = await auth();
    if (!isUuid(sessionId)) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    // deleteMany with the workspace filter so a session from another workspace is never touched.
    const deleted = await prisma.chatSession.deleteMany({
      where: { id: sessionId, workspaceId: workspace.id },
    });
    if (deleted.count === 0) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    return NextResponse.json({ message: "Conversation deleted successfully" });
  } catch (err) {
    const unauthorized = authError(err);
    if (unauthorized) return unauthorized;
    const msg = (err as Error)?.message || "Failed to delete conversation";
    console.error(`[DELETE /api/chats/${sessionId}] Error:`, err);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
