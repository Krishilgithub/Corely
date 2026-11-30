/**
 * Slack Events API handlers for the bot, registered on B2's dispatcher
 * (modules/sources/connectors/slack-events.ts onSlackEvent). The webhook route has already
 * verified the request; these only filter, dedupe and queue `bots.slack.answer`.
 *
 *   app_mention            → answer in the thread (needs the app_mentions:read scope + event)
 *   message (channel_type "im") → a DM to the bot (needs im:history + the message.im event)
 */
import { onSlackEvent, type SlackEventContext } from "@/modules/sources/connectors/slack-events";
import { rateLimit } from "@/lib/rate-limit";
import { enqueueBotJob } from "../queue";
import { cleanSlackText } from "./format";
import { buildSlackAskPayload, SLACK_ANSWER_JOB, type SlackAskKind } from "./handler";

function botUserIds(ctx: SlackEventContext): string[] {
  const ids = new Set<string>();
  for (const s of ctx.sources) {
    const id = (s.config as { botUserId?: unknown } | null)?.botUserId;
    if (typeof id === "string" && id) ids.add(id);
  }
  for (const a of ctx.envelope.authorizations ?? []) if (a.is_bot && a.user_id) ids.add(a.user_id);
  return [...ids];
}

function channelOf(ctx: SlackEventContext): string | null {
  const c = ctx.event.channel;
  return typeof c === "string" ? c : null;
}

/** The question an event carries, or null when the bot should not answer it. */
export function slackEventQuestion(ctx: SlackEventContext): { kind: SlackAskKind; channel: string; user: string; threadTs: string; text: string } | null {
  const e = ctx.event;
  const channel = channelOf(ctx);
  const user = typeof e.user === "string" ? e.user : null;
  if (!channel || !user || !e.ts || ctx.sources.length === 0) return null;
  // Never answer bots (including ourselves), edits, joins or other subtypes.
  if (e.bot_id || (e.subtype && e.subtype !== "file_share") || e.hidden) return null;
  const bots = botUserIds(ctx);
  if (bots.includes(user)) return null;
  let kind: SlackAskKind;
  if (e.type === "app_mention") kind = "mention";
  else if (e.type === "message" && e.channel_type === "im") kind = "dm";
  else return null;
  let text = typeof e.text === "string" ? e.text : "";
  for (const id of bots) text = cleanSlackText(text, id);
  text = cleanSlackText(text);
  return { kind, channel, user, threadTs: e.thread_ts ?? e.ts, text };
}

async function onQuestion(ctx: SlackEventContext): Promise<void> {
  const q = slackEventQuestion(ctx);
  if (!q) return;
  const teamId = ctx.envelope.team_id ?? (typeof ctx.event.team === "string" ? ctx.event.team : null);
  if (!teamId) return;
  // Slack re-delivers events it thinks we missed: answer each message once.
  const seen = await rateLimit({ key: `bot:slack:event:${teamId}:${q.channel}:${ctx.event.ts}`, limit: 1, windowSec: 3600 });
  if (!seen.success) return;
  const payload = buildSlackAskPayload({
    kind: q.kind,
    teamId,
    slackUserId: q.user,
    channelId: q.channel,
    threadTs: q.threadTs,
    question: q.text,
    responseUrl: null,
  });
  await enqueueBotJob(SLACK_ANSWER_JOB, payload, {
    dedupeKey: `${SLACK_ANSWER_JOB}:${teamId}:${q.channel}:${ctx.event.ts}`,
    workspaceId: ctx.sources[0]?.workspaceId ?? null,
  });
}

/** Idempotent (handlers are registered by name). Called by the dispatcher's default registration. */
export function registerSlackBotEventHandlers(): void {
  onSlackEvent("app_mention", "corely.bot.mention", onQuestion);
  onSlackEvent("message", "corely.bot.dm", onQuestion);
}
