/**
 * The `bots.slack.answer` job: answer one Slack question (slash command, @mention or DM).
 *
 * Routes only verify the request and queue this job (Slack wants a response within 3 seconds);
 * the job resolves who is asking, answers with their access and delivers the reply:
 *
 *   DM with the bot   → in a thread under the question (only the asker and the bot are there).
 *   @mention          → in the thread for everyone when the answer is workspace-public (every
 *                       document given to the model is visible to all workspace members, no
 *                       earlier private answer in the conversation, channel not shared with
 *                       another organisation, and the workspace allows channel answers);
 *                       otherwise ephemerally, in the thread, to the asker only.
 *   /noviant           → same rule: a channel message (its thread continues the conversation)
 *                       or an ephemeral reply through the command's response_url.
 * Unknown askers get a private "link your Noviant account" message instead.
 */
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { appUrl } from "@/lib/app-url";
import { rateLimit } from "@/lib/rate-limit";
import { answerForBot, logBotAnswer, type BotAnswer, type BotDelivery } from "../answer";
import { createLinkToken, linkPath, resolveAsker, type ResolvedAsker } from "../identity";
import { findOrCreateBotSession, setSessionThread, slackThreadKey } from "../sessions";
import { BOT_ANSWER_MAX_AGE_MS, BOT_EXTERNAL_RATE_LIMIT, BOT_MAX_QUESTION_CHARS, readBotSettings } from "../settings";
import { renderSlackAnswer, renderSlackNotice, type SlackMessage } from "./format";
import {
  postToResponseUrl,
  slackChannelInfo,
  slackPostEphemeral,
  slackPostMessage,
  slackUserInfo,
  type SlackUserInfo,
} from "./api";

export const SLACK_ANSWER_JOB = "bots.slack.answer";

export type SlackAskKind = "command" | "mention" | "dm";

export type SlackAskPayload = {
  kind: SlackAskKind;
  teamId: string;
  slackUserId: string;
  channelId: string;
  /** Mentions and DMs: the thread to answer in (the question's thread, or the question itself). */
  threadTs: string | null;
  /** The question, encrypted at rest in the job row (lib/crypto). */
  questionEnc: string;
  /** Slash commands: where to reply. */
  responseUrl: string | null;
  /** Epoch ms when Slack delivered it; stale jobs are dropped. */
  receivedAt: number;
};

export function buildSlackAskPayload(input: Omit<SlackAskPayload, "questionEnc" | "receivedAt"> & { question: string }): SlackAskPayload {
  const { question, ...rest } = input;
  return { ...rest, questionEnc: encrypt(question.slice(0, BOT_MAX_QUESTION_CHARS)), receivedAt: Date.now() };
}

export const SLACK_HELP_TEXT =
  "Ask me anything about your company's connected tools, e.g. `/noviant what did we decide about the pricing page?` or mention @Noviant in a thread. Answers use your own Noviant access.";
export const SLACK_NOT_CONNECTED_TEXT =
  "This Slack workspace isn't connected to a Noviant workspace (or Noviant in Slack is turned off). A Noviant admin can connect Slack on the Sources page.";
export const SLACK_ERROR_TEXT = "Noviant couldn't answer right now. Try again in a moment.";
export const SLACK_PRIVATE_SOURCES_NOTE =
  "Only you can see this answer: it uses sources that not everyone in this channel can see in Noviant.";
export const SLACK_PRIVATE_POLICY_NOTE = "Only you can see this answer: this workspace keeps Noviant's channel answers private.";

interface CandidateSource {
  id: string;
  workspaceId: string;
  token: string;
  channelReplies: "auto" | "private";
}

/** Slack sources connected to this team in workspaces that have the Slack bot on, oldest first. */
export async function candidateSources(teamId: string): Promise<CandidateSource[]> {
  const rows = await prisma.source.findMany({
    where: { type: "slack", config: { path: ["teamId"], equals: teamId } },
    orderBy: { createdAt: "asc" },
    select: { id: true, workspaceId: true, accessToken: true, workspace: { select: { settings: true } } },
  });
  const out: CandidateSource[] = [];
  for (const r of rows) {
    const settings = readBotSettings(r.workspace.settings);
    if (!settings.slack.enabled || !r.accessToken) continue;
    try {
      out.push({ id: r.id, workspaceId: r.workspaceId, token: decrypt(r.accessToken), channelReplies: settings.slack.channelReplies });
    } catch {
      // Undecryptable token (key rotated away): this source cannot post.
    }
  }
  return out;
}

export interface SlackHandlerDeps {
  answer?: typeof answerForBot;
  now?: () => number;
}

/** Sends `message` to the asker only. */
async function replyPrivately(payload: SlackAskPayload, token: string | null, message: SlackMessage): Promise<void> {
  if (payload.kind === "command" && payload.responseUrl) {
    await postToResponseUrl(payload.responseUrl, message, { responseType: "ephemeral" });
    return;
  }
  if (!token) return;
  if (payload.kind === "dm") {
    await slackPostMessage(token, { channel: payload.channelId, threadTs: payload.threadTs, message });
    return;
  }
  await slackPostEphemeral(token, { channel: payload.channelId, user: payload.slackUserId, threadTs: payload.threadTs, message });
}

/** Channels shared with another organisation (Slack Connect) never get public answers. */
async function channelIsInternal(token: string, channelId: string): Promise<boolean> {
  try {
    const info = await slackChannelInfo(token, channelId);
    return !info.is_ext_shared && !info.is_pending_ext_shared;
  } catch {
    return false; // can't tell → treat as not safe
  }
}

/** Runs one queued Slack question end to end. Never throws (a retry could post twice). */
export async function handleSlackAsk(payload: SlackAskPayload, deps: SlackHandlerDeps = {}): Promise<{ delivery: BotDelivery | "link_prompt" | "dropped" | "not_connected" | "help" | "error" }> {
  const now = deps.now ?? Date.now;
  if (!payload?.teamId || !payload.slackUserId || !payload.channelId) return { delivery: "dropped" };
  if (now() - Number(payload.receivedAt || 0) > BOT_ANSWER_MAX_AGE_MS) return { delivery: "dropped" };

  let token: string | null = null;
  try {
    const question = decrypt(payload.questionEnc).trim();
    const candidates = await candidateSources(payload.teamId);
    token = candidates[0]?.token ?? null;
    if (candidates.length === 0) {
      if (payload.kind === "command") await replyPrivately(payload, null, renderSlackNotice(SLACK_NOT_CONNECTED_TEXT));
      return { delivery: "not_connected" };
    }

    const ext = await rateLimit({ key: `bot:slack:ext:${payload.teamId}:${payload.slackUserId}`, ...BOT_EXTERNAL_RATE_LIMIT });
    if (!ext.success) return { delivery: "dropped" };

    if (!question || /^help\??$/i.test(question)) {
      await replyPrivately(payload, token, renderSlackNotice(SLACK_HELP_TEXT));
      return { delivery: "help" };
    }

    let profile: SlackUserInfo | null = null;
    const lookupEmail = async () => {
      profile = profile ?? (await slackUserInfo(token!, payload.slackUserId).catch(() => null));
      return profile?.is_bot || profile?.deleted ? null : profile?.profile?.email ?? null;
    };
    const asker: ResolvedAsker | null = await resolveAsker({
      provider: "slack",
      externalId: payload.slackUserId,
      workspaceIds: candidates.map((c) => c.workspaceId),
      email: lookupEmail,
    });

    if (!asker) {
      const p = profile as SlackUserInfo | null;
      const linkToken = await createLinkToken({
        provider: "slack",
        externalId: payload.slackUserId,
        displayName: p?.profile?.display_name || p?.real_name || p?.name || null,
        teamName: null,
        email: p?.profile?.email ?? null,
        workspaceId: candidates[0].workspaceId,
        tenantId: null,
      });
      await replyPrivately(
        payload,
        token,
        renderSlackNotice(
          "Connect your Noviant account to ask Noviant in Slack. Answers use your own Noviant access, so Noviant needs to know who you are. The link works once and expires in 15 minutes; don't share it.",
          { label: "Connect your Noviant account", url: appUrl(linkPath(linkToken)), style: "primary" }
        )
      );
      return { delivery: "link_prompt" };
    }

    const source = candidates.find((c) => c.workspaceId === asker.workspaceId) ?? candidates[0];
    token = source.token;
    const threadKey = payload.kind !== "command" && payload.threadTs ? slackThreadKey(payload.channelId, payload.threadTs) : null;
    const session = await findOrCreateBotSession({
      workspaceId: asker.workspaceId,
      userId: asker.user.id,
      channel: "slack",
      externalThreadId: threadKey,
      question,
    });

    const answer: BotAnswer = await (deps.answer ?? answerForBot)({
      user: asker.user,
      workspaceId: asker.workspaceId,
      question,
      sessionId: session.id,
      platform: "slack",
      scope: "full",
    });

    const delivery = await deliver(payload, source, answer, question);
    await logBotAnswer({
      workspaceId: asker.workspaceId,
      userId: asker.user.id,
      platform: "slack",
      answer,
      delivery,
      conversationType: payload.kind,
    });
    return { delivery };
  } catch (err) {
    console.error("[bots.slack] answering failed:", err instanceof Error ? `${err.name}: ${(err as { code?: string }).code ?? ""}` : "error");
    await replyPrivately(payload, token, renderSlackNotice(SLACK_ERROR_TEXT)).catch(() => undefined);
    return { delivery: "error" };
  }
}

async function deliver(payload: SlackAskPayload, source: CandidateSource, answer: BotAnswer, question: string): Promise<BotDelivery> {
  const token = source.token;
  const answered = answer.outcome === "answered" || answer.outcome === "no_knowledge" || answer.outcome === "refused";
  if (!answered) {
    // Budget, rate limit, AI not configured: a private notice with a link to the conversation.
    await replyPrivately(payload, token, renderSlackNotice(answer.text));
    return "not_delivered";
  }

  if (payload.kind === "dm") {
    await slackPostMessage(token, { channel: payload.channelId, threadTs: payload.threadTs, message: renderSlackAnswer(answer) });
    return "direct";
  }

  const policyPrivate = source.channelReplies === "private";
  const isPublic = !policyPrivate && answer.workspacePublic && (await channelIsInternal(token, payload.channelId));

  if (!isPublic) {
    const note = policyPrivate ? SLACK_PRIVATE_POLICY_NOTE : SLACK_PRIVATE_SOURCES_NOTE;
    await replyPrivately(payload, token, renderSlackAnswer(answer, { privateNote: note }));
    return "ephemeral";
  }

  if (payload.kind === "mention") {
    await slackPostMessage(token, { channel: payload.channelId, threadTs: payload.threadTs, message: renderSlackAnswer(answer) });
    return "thread";
  }

  // Slash command answered for everyone: a channel message whose thread continues the conversation.
  const message = renderSlackAnswer(answer, { askedBy: { slackUserId: payload.slackUserId, question } });
  try {
    const posted = await slackPostMessage(token, { channel: payload.channelId, message });
    await setSessionThread(answer.sessionId, slackThreadKey(posted.channel || payload.channelId, posted.ts));
  } catch {
    // The bot is not in this channel (not_in_channel / channel_not_found): Slack posts it for us.
    if (!payload.responseUrl) throw new Error("No way to post in this channel");
    await postToResponseUrl(payload.responseUrl, message, { responseType: "in_channel" });
  }
  return "thread";
}

