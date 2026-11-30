/**
 * "Helpful / Not helpful" from Slack buttons and Teams card actions: the same feedback path as the
 * web app (ChatMessage.feedback, then the `chat.feedback` event that the learning loop listens to).
 */
import { prisma } from "@/lib/db";
import { emitEvent } from "@/lib/events";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Records feedback from a Slack/Teams user on one of THEIR answers (the same rule as the web app: only
 * people who may read the conversation rate it; bot conversations are private to the asker).
 */
export async function recordChatFeedback(input: {
  provider: "slack" | "microsoft";
  externalId: string;
  channel: "slack" | "teams";
  messageId: string;
  feedback: "positive" | "negative";
}): Promise<"saved" | "not_allowed"> {
  if (!UUID_RE.test(input.messageId)) return "not_allowed";
  const identity = await prisma.externalIdentity.findUnique({
    where: { provider_externalId: { provider: input.provider, externalId: input.externalId } },
    select: { userId: true },
  });
  if (!identity) return "not_allowed";
  const message = await prisma.chatMessage.findFirst({
    where: { id: input.messageId, sender: "corely", session: { userId: identity.userId, channel: input.channel } },
    select: { id: true, sessionId: true, session: { select: { workspaceId: true } } },
  });
  if (!message) return "not_allowed";
  await prisma.chatMessage.update({ where: { id: message.id }, data: { feedback: input.feedback } });
  await emitEvent(
    "chat.feedback",
    { messageId: message.id, sessionId: message.sessionId, feedback: input.feedback, reason: null, channel: input.channel },
    { workspaceId: message.session.workspaceId }
  );
  return "saved";
}
