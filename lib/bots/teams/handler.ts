/**
 * Noviant in Microsoft Teams (C8): turning Bot Framework activities into answers.
 *
 * The messaging endpoint (app/api/bots/teams/messages) verifies the JWT and queues
 * `bots.teams.answer`; this job resolves the asker and replies with an Adaptive Card.
 *
 *   1:1 chat ("personal")        → answers with everything the asker may read.
 *   channel / group chat         → Teams has no "only you can see this" messages, so these answers
 *                                  search ONLY workspace-public content (sources shared with
 *                                  everyone, no per-document restrictions) and say so on the card.
 * A Teams organisation (Entra tenant) is connected to a Noviant workspace in Settings (stored as
 * workspace.settings.bots.teams.tenantId). Unknown people get a link only in a 1:1 chat; a link
 * posted in a channel could be used by someone else.
 */
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { appUrl } from "@/lib/app-url";
import { rateLimit } from "@/lib/rate-limit";
import { answerForBot, logBotAnswer, type BotAnswer } from "../answer";
import { UUID_RE } from "../feedback";
import { createLinkToken, linkPath, resolveAsker } from "../identity";
import { findOrCreateBotSession } from "../sessions";
import { BOT_ANSWER_MAX_AGE_MS, BOT_EXTERNAL_RATE_LIMIT, BOT_MAX_QUESTION_CHARS, readBotSettings, teamsBotEnv, type TeamsBotEnv } from "../settings";
import { getTeamsMember, isAllowedServiceUrl, replyToActivity, type TeamsMember } from "./api";
import { cardAttachment, cleanTeamsText, renderTeamsAnswerCard, renderTeamsNoticeCard, TEAMS_FEEDBACK_ACTION, type AdaptiveCard } from "./card";

export const TEAMS_ANSWER_JOB = "bots.teams.answer";
/** Teams 1:1 and group chats have no threads: a conversation continues while it is active. */
const CHAT_IDLE_MS = 8 * 3600_000;

export const TEAMS_PUBLIC_SCOPE_NOTE =
  "Answers in channels and group chats only use sources everyone in the Noviant workspace can see. Message me directly for answers from everything you can access.";
export const TEAMS_HELP_TEXT = "Ask me anything about your company's connected tools, e.g. \"what did we decide about the pricing page?\". Answers use your own Noviant access.";
export const TEAMS_ERROR_TEXT = "Noviant couldn't answer right now. Try again in a moment.";

/** The parts of a Bot Framework activity Noviant reads. */
export interface TeamsActivity {
  type?: string;
  id?: string;
  channelId?: string;
  serviceUrl?: string;
  text?: string;
  value?: unknown;
  from?: { id?: string; name?: string; aadObjectId?: string };
  recipient?: { id?: string; name?: string };
  conversation?: { id?: string; conversationType?: string; tenantId?: string; isGroup?: boolean };
  channelData?: { tenant?: { id?: string }; [key: string]: unknown };
  entities?: Array<{ type?: string; text?: string; mentioned?: { id?: string; name?: string } }>;
}

export type TeamsAskPayload = {
  serviceUrl: string;
  conversationId: string;
  conversationType: "personal" | "channel" | "groupChat";
  activityId: string;
  fromId: string;
  aadObjectId: string;
  tenantId: string;
  questionEnc: string;
  receivedAt: number;
};

function tenantOf(activity: TeamsActivity): string | null {
  const t = activity.conversation?.tenantId ?? activity.channelData?.tenant?.id;
  return typeof t === "string" && t ? t.toLowerCase() : null;
}

function conversationTypeOf(activity: TeamsActivity): TeamsAskPayload["conversationType"] {
  const t = activity.conversation?.conversationType;
  if (t === "channel") return "channel";
  if (t === "groupChat" || activity.conversation?.isGroup) return "groupChat";
  return "personal";
}

/** A question to answer from this activity, or null (other activity types, feedback, bad data). */
export function teamsQuestion(activity: TeamsActivity): Omit<TeamsAskPayload, "questionEnc" | "receivedAt"> & { question: string } | null {
  if (activity.type !== "message" || activity.channelId !== "msteams") return null;
  if (activity.value && typeof activity.value === "object") return null; // card submit, handled separately
  const serviceUrl = activity.serviceUrl;
  const conversationId = activity.conversation?.id;
  const fromId = activity.from?.id;
  const aadObjectId = activity.from?.aadObjectId;
  const tenantId = tenantOf(activity);
  if (!serviceUrl || !isAllowedServiceUrl(serviceUrl) || !conversationId || !activity.id || !fromId || !aadObjectId || !tenantId) return null;
  const botMentions = (activity.entities ?? [])
    .filter((e) => e.type === "mention" && e.mentioned?.id && e.mentioned.id === activity.recipient?.id)
    .map((e) => e.text ?? "");
  const question = cleanTeamsText(activity.text ?? "", botMentions).slice(0, BOT_MAX_QUESTION_CHARS);
  return {
    serviceUrl,
    conversationId,
    conversationType: conversationTypeOf(activity),
    activityId: activity.id,
    fromId,
    aadObjectId,
    tenantId,
    question,
  };
}

export function buildTeamsAskPayload(q: NonNullable<ReturnType<typeof teamsQuestion>>): TeamsAskPayload {
  const { question, ...rest } = q;
  return { ...rest, questionEnc: encrypt(question), receivedAt: Date.now() };
}

/** Workspaces that connected this Entra tenant and have the Teams bot on, oldest first. */
export async function teamsCandidateWorkspaces(tenantId: string): Promise<string[]> {
  const rows = await prisma.workspace.findMany({
    where: { settings: { path: ["bots", "teams", "tenantId"], equals: tenantId.toLowerCase() } },
    orderBy: { createdAt: "asc" },
    select: { id: true, settings: true },
  });
  return rows.filter((w) => readBotSettings(w.settings).teams.enabled).map((w) => w.id);
}

export interface TeamsHandlerDeps {
  answer?: typeof answerForBot;
  env?: TeamsBotEnv | null;
  now?: () => number;
}

async function sendCard(env: TeamsBotEnv, p: TeamsAskPayload, card: AdaptiveCard): Promise<void> {
  await replyToActivity(env, {
    serviceUrl: p.serviceUrl,
    conversationId: p.conversationId,
    activityId: p.activityId,
    activity: { type: "message", attachments: [cardAttachment(card)] },
  });
}

/** Runs one queued Teams question end to end. Never throws (a retry could reply twice). */
export async function handleTeamsAsk(payload: TeamsAskPayload, deps: TeamsHandlerDeps = {}): Promise<{ delivery: string }> {
  const now = deps.now ?? Date.now;
  const env = deps.env === undefined ? teamsBotEnv() : deps.env;
  if (!env || !payload?.serviceUrl || !isAllowedServiceUrl(payload.serviceUrl)) return { delivery: "dropped" };
  if (now() - Number(payload.receivedAt || 0) > BOT_ANSWER_MAX_AGE_MS) return { delivery: "dropped" };

  try {
    const question = decrypt(payload.questionEnc).trim();
    const workspaceIds = await teamsCandidateWorkspaces(payload.tenantId);
    if (workspaceIds.length === 0) {
      await sendCard(
        env,
        payload,
        renderTeamsNoticeCard(
          `This Microsoft Teams organization isn't connected to a Noviant workspace (or Noviant in Teams is turned off). A Noviant admin can connect it in Noviant → Settings → Workspace → Noviant in Slack and Teams, using tenant ID ${payload.tenantId}.`
        )
      );
      return { delivery: "not_connected" };
    }

    const ext = await rateLimit({ key: `bot:teams:ext:${payload.tenantId}:${payload.aadObjectId}`, ...BOT_EXTERNAL_RATE_LIMIT });
    if (!ext.success) return { delivery: "dropped" };
    if (!question || /^help\??$/i.test(question)) {
      await sendCard(env, payload, renderTeamsNoticeCard(TEAMS_HELP_TEXT));
      return { delivery: "help" };
    }

    let member: TeamsMember | null = null;
    const lookupEmail = async () => {
      member = member ?? (await getTeamsMember(env, payload.serviceUrl, payload.conversationId, payload.fromId).catch(() => null));
      return member?.email || (member?.userPrincipalName?.includes("@") ? member.userPrincipalName : null) || null;
    };
    const asker = await resolveAsker({ provider: "microsoft", externalId: payload.aadObjectId, workspaceIds, email: lookupEmail });

    if (!asker) {
      if (payload.conversationType !== "personal") {
        await sendCard(env, payload, renderTeamsNoticeCard("I don't know who you are in Noviant yet. Send me a direct message (1:1 chat with Noviant) to connect your Noviant account."));
        return { delivery: "link_prompt_redirect" };
      }
      const m = member as TeamsMember | null;
      const token = await createLinkToken({
        provider: "microsoft",
        externalId: payload.aadObjectId,
        displayName: m?.name ?? null,
        teamName: null,
        email: m?.email ?? m?.userPrincipalName ?? null,
        workspaceId: null,
        tenantId: payload.tenantId,
      });
      await sendCard(
        env,
        payload,
        renderTeamsNoticeCard(
          "Connect your Noviant account to ask Noviant in Teams. Answers use your own Noviant access, so Noviant needs to know who you are. The link works once and expires in 15 minutes; don't share it.",
          { title: "Connect your Noviant account", url: appUrl(linkPath(token)) }
        )
      );
      return { delivery: "link_prompt" };
    }

    const personal = payload.conversationType === "personal";
    const session = await findOrCreateBotSession({
      workspaceId: asker.workspaceId,
      userId: asker.user.id,
      channel: "teams",
      externalThreadId: payload.conversationId,
      question,
      ...(payload.conversationType === "channel" ? {} : { maxIdleMs: CHAT_IDLE_MS }),
    });
    const answer: BotAnswer = await (deps.answer ?? answerForBot)({
      user: asker.user,
      workspaceId: asker.workspaceId,
      question,
      sessionId: session.id,
      platform: "teams",
      scope: personal ? "full" : "workspace_public",
    });

    const answered = answer.outcome === "answered" || answer.outcome === "no_knowledge" || answer.outcome === "refused";
    const card = answered
      ? renderTeamsAnswerCard(answer, { note: personal ? null : TEAMS_PUBLIC_SCOPE_NOTE })
      : renderTeamsNoticeCard(answer.text);
    await sendCard(env, payload, card);
    const delivery = !answered ? "not_delivered" : personal ? "direct" : "channel_public_scope";
    await logBotAnswer({ workspaceId: asker.workspaceId, userId: asker.user.id, platform: "teams", answer, delivery, conversationType: payload.conversationType });
    return { delivery };
  } catch (err) {
    console.error("[bots.teams] answering failed:", err instanceof Error ? err.name : "error");
    await sendCard(env, payload, renderTeamsNoticeCard(TEAMS_ERROR_TEXT)).catch(() => undefined);
    return { delivery: "error" };
  }
}

// ── Feedback (Action.Submit on an answer card) ───────────────────────────────

export interface TeamsFeedback {
  messageId: string;
  feedback: "positive" | "negative";
}


export function teamsFeedbackOf(activity: TeamsActivity): TeamsFeedback | null {
  if (activity.type !== "message" || !activity.value || typeof activity.value !== "object") return null;
  const v = activity.value as { corelyAction?: unknown; messageId?: unknown; feedback?: unknown };
  if (v.corelyAction !== TEAMS_FEEDBACK_ACTION) return null;
  if (typeof v.messageId !== "string" || !UUID_RE.test(v.messageId)) return null;
  if (v.feedback !== "positive" && v.feedback !== "negative") return null;
  return { messageId: v.messageId, feedback: v.feedback };
}
