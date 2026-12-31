/**
 * Ask Noviant conversations that live in Slack or Teams (ChatSession.channel "slack" | "teams").
 *
 * A thread in the chat tool maps to one conversation PER ASKER: ChatSession.externalThreadId is
 * "<channel id>:<thread ts>" in Slack and the conversation id in Teams. Two people asking in the same
 * Slack thread get separate conversations, because each answer uses that person's own access and
 * one person's earlier answers must never feed the other's history.
 */
import { prisma } from "@/lib/db";

export type BotChannel = "slack" | "teams";

/** Conversation key for a Slack thread. */
export function slackThreadKey(channelId: string, threadTs: string): string {
  return `${channelId}:${threadTs}`;
}

function titleFrom(question: string): string {
  const flat = question.replace(/\s+/g, " ").trim();
  return flat.slice(0, 40) + (flat.length > 40 ? "..." : "") || "Question";
}

export interface BotSessionInput {
  workspaceId: string;
  userId: string;
  channel: BotChannel;
  /** Null for answers with no thread to continue (e.g. an ephemeral slash-command reply). */
  externalThreadId: string | null;
  question: string;
  /** Only continue a conversation updated within this window (Teams 1:1 chats have no threads). */
  maxIdleMs?: number;
}

/** The asker's conversation for this thread, created when there is none yet. */
export async function findOrCreateBotSession(input: BotSessionInput): Promise<{ id: string; created: boolean }> {
  if (input.externalThreadId) {
    const existing = await prisma.chatSession.findFirst({
      where: {
        workspaceId: input.workspaceId,
        userId: input.userId,
        channel: input.channel,
        externalThreadId: input.externalThreadId,
        ...(input.maxIdleMs ? { updatedAt: { gte: new Date(Date.now() - input.maxIdleMs) } } : {}),
      },
      // Oldest first, so concurrent creations converge on one conversation.
      orderBy: input.maxIdleMs ? { updatedAt: "desc" } : { createdAt: "asc" },
      select: { id: true },
    });
    if (existing) return { id: existing.id, created: false };
  }
  const created = await prisma.chatSession.create({
    data: {
      workspaceId: input.workspaceId,
      userId: input.userId,
      visibility: "private",
      channel: input.channel,
      externalThreadId: input.externalThreadId,
      title: titleFrom(input.question),
    },
    select: { id: true },
  });
  return { id: created.id, created: true };
}

/** Attach a thread to a conversation once the answer's own message (and so its thread) exists. */
export async function setSessionThread(sessionId: string, externalThreadId: string): Promise<void> {
  await prisma.chatSession.update({ where: { id: sessionId }, data: { externalThreadId } });
}
