/**
 * Slack actions. Posts as the Noviant Slack app (bot token of a connected Slack source).
 * Needs the bot scope chat:write, requested by app/api/sources/slack/connect since Wave 3: Slack
 * sources connected earlier must be reconnected (Sources → Slack → Reconnect) before posting works.
 * https://api.slack.com/methods/chat.postMessage
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { HttpError, withRetry } from "@/lib/retry";
import { defineAction, PermanentActionError, type ActionAvailability, type AnyActionDefinition } from "../types";

export const SLACK_WRITE_SCOPES = ["chat:write"];
const POST_MESSAGE_URL = "https://slack.com/api/chat.postMessage";

const RECONNECT = "Slack access is no longer valid. Reconnect Slack from Sources.";
const ERROR_MESSAGES: Record<string, string> = {
  not_in_channel: "The Noviant app isn't in that channel. Invite it with /invite @Noviant, then try again.",
  channel_not_found: "Slack couldn't find that channel. Use the channel ID (C0123…) or check the name.",
  is_archived: "That Slack channel is archived.",
  missing_scope: "Noviant can't post yet: reconnect Slack from Sources to grant the chat:write permission.",
  msg_too_long: "The message is too long for Slack.",
  no_text: "The message is empty.",
  restricted_action: "This Slack workspace doesn't allow the app to post in that channel.",
  invalid_auth: RECONNECT,
  not_authed: RECONNECT,
  token_revoked: RECONNECT,
  token_expired: RECONNECT,
  account_inactive: RECONNECT,
  app_uninstalled: RECONNECT,
};

function grantedScopes(config: unknown): string[] {
  const scope = (config as { scope?: unknown } | null)?.scope;
  return typeof scope === "string" ? scope.split(/[\s,]+/).filter(Boolean) : [];
}

/** The Slack source to post with: one with chat:write, the actor's own first. */
export async function findSlackSource(workspaceId: string, preferUserId?: string) {
  const sources = await prisma.source.findMany({
    where: { workspaceId, type: "slack", accessToken: { not: null } },
    select: { id: true, userId: true, accessToken: true, config: true, name: true },
    orderBy: { createdAt: "asc" },
  });
  const writable = sources.filter((s) => grantedScopes(s.config).includes("chat:write"));
  const pick = writable.find((s) => s.userId === preferUserId) ?? writable[0] ?? null;
  return { source: pick, anyConnected: sources.length > 0 };
}

export async function slackAvailability(workspaceId: string, actorId: string): Promise<ActionAvailability> {
  const { source, anyConnected } = await findSlackSource(workspaceId, actorId);
  if (source) return { available: true };
  if (!anyConnected) return { available: false, reason: "Connect Slack first", href: "/dashboard/sources" };
  return { available: false, reason: "Reconnect Slack to allow posting (chat:write)", href: "/dashboard/sources" };
}

/** Turn broadcast mentions into plain text so templated content can't ping a whole channel. */
export function defuseBroadcasts(text: string): string {
  return text.replace(/<!(channel|here|everyone)(\|[^>]*)?>/gi, "@$1");
}

const postMessage = defineAction({
  type: "slack.post_message",
  provider: "slack",
  label: "Post a Slack message",
  description: "Post a message to a Slack channel as the Noviant app. The app must be a member of the channel.",
  external: true,
  requiresApproval: true,
  askable: true,
  input: z.object({
    channel: z
      .string()
      .trim()
      .min(1, "Pick a channel.")
      .max(120)
      .regex(/^#?[\w.-]+$/, "Use a channel ID (C0123…) or name (#general).")
      .meta({ title: "Channel", description: "Channel ID (C0123…) or name (#general)" }),
    text: z.string().trim().min(1, "Write the message.").max(3900).meta({ title: "Message", widget: "textarea" }),
    threadTs: z
      .string()
      .trim()
      .regex(/^\d{6,}\.\d+$/, "Use a Slack message timestamp, e.g. 1700000000.000100.")
      .optional()
      .meta({ title: "Reply in thread", description: "Timestamp of the parent message" }),
  }),
  summarize: (i) => `Post to Slack ${i.channel.startsWith("#") || /^[CGD][A-Z0-9]+$/.test(i.channel) ? i.channel : `#${i.channel}`}${i.threadTs ? " (in a thread)" : ""}: “${i.text.slice(0, 140)}${i.text.length > 140 ? "…" : ""}”`,
  availability: slackAvailability,
  run: async (ctx, i) => {
    const { source, anyConnected } = await findSlackSource(ctx.workspaceId, ctx.actor.id);
    if (!source?.accessToken) {
      throw new PermanentActionError(anyConnected ? ERROR_MESSAGES.missing_scope : "Connect Slack from Sources before posting.");
    }
    const token = decrypt(source.accessToken);
    const doFetch = ctx.fetch ?? fetch;
    const body = await withRetry(
      async () => {
        const res = await doFetch(POST_MESSAGE_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify({
            channel: i.channel.replace(/^#/, ""),
            text: defuseBroadcasts(i.text),
            ...(i.threadTs ? { thread_ts: i.threadTs } : {}),
            unfurl_links: false,
          }),
          signal: ctx.signal,
        });
        // Only 429 is safe to retry here: Slack did not post. Other failures go to the step retry policy.
        if (res.status === 429) throw new HttpError("Slack rate limit", 429, Number(res.headers.get("retry-after")) * 1000 || null);
        if (res.status >= 500) throw new HttpError(`Slack HTTP ${res.status}`, res.status);
        return (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; channel?: string; ts?: string };
      },
      { retries: 2, isRetryable: (err) => err instanceof HttpError && err.status === 429, signal: ctx.signal }
    );
    if (!body.ok) {
      const code = body.error ?? "unknown_error";
      if (code === "ratelimited") throw new HttpError("Slack rate limit", 429);
      throw new PermanentActionError(ERROR_MESSAGES[code] ?? `Slack refused the message (${code}).`);
    }
    return { channel: body.channel ?? i.channel, ts: body.ts ?? null, sourceId: source.id };
  },
});

export const slackActions: AnyActionDefinition[] = [postMessage];
