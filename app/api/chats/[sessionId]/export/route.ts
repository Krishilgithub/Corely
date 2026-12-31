import { NextRequest } from "next/server";
import { auth } from "@/lib/auth-server";
import { prisma } from "@/lib/db";
import { errorResponse } from "@/lib/api-response";
import { findReadableChat, chatPermissionsFor } from "@/lib/chat-access";
import { getVisibleSourceIds } from "@/lib/source-access";
import { readableCitedDocuments, redactCitations } from "../../redact";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * GET /api/chats/[sessionId]/export
 * Returns a Markdown file with the full conversation transcript. Only for conversations the
 * caller may read (lib/chat-access.ts); citations of sources or documents they can't open are redacted.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  try {
    const { user, workspace } = await auth();
    const { sessionId } = await params;

    const chat = await findReadableChat(user, sessionId);
    if (!chat) return errorResponse("Session not found", 404);
    const messages = await prisma.chatMessage.findMany({ where: { sessionId: chat.id }, orderBy: { createdAt: "asc" } });
    const session = { ...chat, messages };
    const [visibleIds, readableDocs] = await Promise.all([getVisibleSourceIds(user), readableCitedDocuments(user, messages)]);
    const visible = new Set(visibleIds);
    const { isOwner } = chatPermissionsFor(user, chat);

    const lines: string[] = [
      `# ${session.title}`,
      ``,
      `**Workspace:** ${workspace.name}`,
      `**Exported:** ${new Date().toLocaleString("en-US", { dateStyle: "full", timeStyle: "short" })}`,
      `**Session ID:** ${session.id}`,
      ``,
      `---`,
      ``,
    ];

    for (const msg of session.messages) {
      const sender = msg.sender === "user" ? "**You**" : "**Noviant AI**";
      const time = new Date(msg.createdAt).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
      lines.push(`### ${sender} · ${time}`);
      lines.push(``);
      lines.push(msg.text);
      lines.push(``);

      // Append sources if present and is a Noviant message
      if (msg.sender === "corely" && msg.sources) {
        const sources = redactCitations(msg.sources, visible, isOwner, readableDocs) as Array<{ title?: string; url?: string; type?: string; confidenceScore?: number }>;
        if (Array.isArray(sources) && sources.length > 0) {
          lines.push(`> **Sources used:** ${sources.map(s => s.title || "Unnamed").join(", ")}`);
          lines.push(``);
        }
      }

      if (msg.feedback) {
        lines.push(`> *Feedback: ${msg.feedback === "positive" ? "👍 Helpful" : "👎 Not helpful"}*`);
        lines.push(``);
      }

      lines.push(`---`);
      lines.push(``);
    }

    const markdown = lines.join("\n");
    const filename = `noviant-chat-${session.title.slice(0, 30).replace(/[^a-zA-Z0-9]/g, "-") || "conversation"}.md`;

    await logAudit({
      workspaceId: workspace.id,
      userId: user.id,
      action: "chat.export",
      targetType: "chat",
      targetId: chat.id,
      details: JSON.stringify({ format: "markdown", owner: isOwner }),
      request: _req,
    });
    return new Response(markdown, {
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("GET /api/chats/[sessionId]/export error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
