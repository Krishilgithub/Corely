/**
 * Slack Events API: request verification, the event dispatcher, and the indexing handler (CON-05).
 *
 * The route (app/api/webhooks/slack/route.ts) verifies the signature, answers url_verification and
 * hands every `event_callback` to dispatchSlackEvent(). Handlers must be fast (Slack wants a 200
 * within 3 s and retries otherwise): record work and enqueue jobs, never call Slack or an LLM inline.
 *
 * Other features hook in with onSlackEvent (Wave 3: the Slack bot answering questions):
 *
 *   onSlackEvent("app_mention", async ({ event, sources }) => { await enqueue("slack.answer", …) });
 *
 * The indexing handler turns message/channel/member/file events into targeted work for the Slack
 * connector (Source.syncCursor.pending) and queues a debounced `source.sync` (trigger "webhook").
 */
import { createHmac } from "node:crypto";
import { prisma } from "@/lib/db";
import { safeEqual } from "@/lib/webhooks/verify";
import { deleteDocuments } from "@/modules/sources/pipeline";
import { documentExternalIds, type PendingItem } from "./slack-notion-state";
import { dayOf, slackChannelPrefix } from "./slack-format";

// ── Verification ─────────────────────────────────────────────────────────────

/** Requests older (or newer) than this are rejected as replays. */
export const SLACK_SIGNATURE_MAX_AGE_SECONDS = 5 * 60;

/**
 * Slack request signing (v0): `X-Slack-Signature: v0=<hex HMAC-SHA256(signing secret, "v0:<ts>:<raw body>")>`
 * with `X-Slack-Request-Timestamp` within five minutes. https://api.slack.com/authentication/verifying-requests-from-slack
 */
export function verifySlackSignature(input: {
  rawBody: string;
  timestamp: string | null;
  signature: string | null;
  signingSecret: string;
  nowSeconds?: number;
}): boolean {
  const { rawBody, timestamp, signature, signingSecret } = input;
  if (!signingSecret || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > SLACK_SIGNATURE_MAX_AGE_SECONDS) return false;
  const expected = `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`;
  return safeEqual(signature.trim(), expected);
}

// ── Envelope types ───────────────────────────────────────────────────────────

export interface SlackEvent {
  type: string;
  subtype?: string;
  channel?: string | { id?: string };
  channel_type?: string;
  user?: string;
  ts?: string;
  thread_ts?: string;
  event_ts?: string;
  file_id?: string;
  team?: string;
  message?: { ts?: string; thread_ts?: string; user?: string };
  previous_message?: { ts?: string; thread_ts?: string };
  deleted_ts?: string;
  [key: string]: unknown;
}

export interface SlackEventEnvelope {
  type: "event_callback";
  team_id?: string;
  enterprise_id?: string;
  api_app_id?: string;
  event_id?: string;
  event_time?: number;
  authorizations?: Array<{ team_id?: string; enterprise_id?: string; user_id?: string; is_bot?: boolean }>;
  event: SlackEvent;
}

export interface SlackSourceRef {
  id: string;
  workspaceId: string;
  config: unknown;
}

export interface SlackEventContext {
  envelope: SlackEventEnvelope;
  event: SlackEvent;
  /** Noviant sources connected to the Slack workspace the event came from (may be empty). */
  sources: SlackSourceRef[];
  /** X-Slack-Retry-Num: set when Slack is re-delivering an event it thinks we missed. */
  retryNum: number | null;
}

export type SlackEventHandler = (ctx: SlackEventContext) => Promise<void> | void;

// ── Dispatcher ───────────────────────────────────────────────────────────────

const globalHandlers = globalThis as unknown as { corelySlackEventHandlers?: Map<string, Map<string, SlackEventHandler>> };
const handlers: Map<string, Map<string, SlackEventHandler>> = (globalHandlers.corelySlackEventHandlers ??= new Map());

/**
 * Run `handler` for events of `type` ("message", "app_mention"…) or "*" for all. `name` makes
 * registration idempotent (hot reload, repeated imports). Returns an unsubscribe function.
 */
export function onSlackEvent(type: string, name: string, handler: SlackEventHandler): () => void {
  const byName = handlers.get(type) ?? new Map<string, SlackEventHandler>();
  byName.set(name, handler);
  handlers.set(type, byName);
  return () => {
    handlers.get(type)?.delete(name);
  };
}

/** Tests only. */
export function clearSlackEventHandlers(): void {
  handlers.clear();
  defaultsRegistered = false;
}

function teamIdsOf(envelope: SlackEventEnvelope): string[] {
  const ids = new Set<string>();
  if (envelope.team_id) ids.add(envelope.team_id);
  if (typeof envelope.event?.team === "string") ids.add(envelope.event.team);
  for (const a of envelope.authorizations ?? []) if (a.team_id) ids.add(a.team_id);
  return [...ids];
}

/** Noviant Slack sources connected to these Slack team ids (Source.config.teamId). */
export async function sourcesForTeams(teamIds: string[]): Promise<SlackSourceRef[]> {
  if (teamIds.length === 0) return [];
  return prisma.source.findMany({
    where: { type: "slack", OR: teamIds.map(teamId => ({ config: { path: ["teamId"], equals: teamId } })) },
    select: { id: true, workspaceId: true, config: true },
  });
}

let defaultsRegistered = false;

async function ensureDefaultHandlers() {
  if (defaultsRegistered) return;
  // Wave 3 (C8): Noviant answering @mentions and DMs in Slack (lib/bots/slack/events.ts).
  const { registerSlackBotEventHandlers } = await import("@/lib/bots/slack/events");
  defaultsRegistered = true;
  onSlackEvent("*", "corely.indexing", indexingHandler);
  registerSlackBotEventHandlers();
}

export interface DispatchResult {
  sources: number;
  handlers: number;
  failed: number;
}

/** Run every handler registered for this event's type (and "*"). Handler errors are logged, not thrown. */
export async function dispatchSlackEvent(envelope: SlackEventEnvelope, options: { retryNum?: number | null } = {}): Promise<DispatchResult> {
  await ensureDefaultHandlers();
  const event = envelope.event;
  if (!event?.type) return { sources: 0, handlers: 0, failed: 0 };
  const sources = await sourcesForTeams(teamIdsOf(envelope));
  const ctx: SlackEventContext = { envelope, event, sources, retryNum: options.retryNum ?? null };
  const list = [...(handlers.get(event.type)?.entries() ?? []), ...(handlers.get("*")?.entries() ?? [])];
  const results = await Promise.allSettled(list.map(([, h]) => Promise.resolve().then(() => h(ctx))));
  let failed = 0;
  results.forEach((r, i) => {
    if (r.status === "rejected") {
      failed++;
      console.error(`[Slack events] handler "${list[i][0]}" failed for ${event.type}:`, r.reason instanceof Error ? r.reason.message : r.reason);
    }
  });
  return { sources: sources.length, handlers: list.length, failed };
}

// ── Indexing handler ─────────────────────────────────────────────────────────

function channelIdOf(event: SlackEvent): string | null {
  const c = event.channel;
  if (typeof c === "string") return c;
  if (c && typeof c === "object" && typeof c.id === "string") return c.id;
  return null;
}

/** Work items for a message that was posted, edited or deleted at `ts` (in thread `threadTs`). */
function messageItems(channel: string, ts: string | undefined, threadTs: string | undefined): PendingItem[] {
  if (!ts) return [];
  if (threadTs) return [{ k: "thread", c: channel, ts: threadTs }];
  return [{ k: "day", c: channel, v: dayOf(ts) }];
}

/** Map a Slack event to connector work. Unknown or irrelevant events map to nothing. */
export function slackEventToPending(event: SlackEvent): PendingItem[] {
  const channel = channelIdOf(event);
  switch (event.type) {
    case "message": {
      if (!channel || event.channel_type === "app_home") return [];
      switch (event.subtype) {
        case "message_changed":
          return messageItems(channel, event.message?.ts, event.message?.thread_ts);
        case "message_deleted": {
          const prev = event.previous_message;
          return messageItems(channel, prev?.ts ?? event.deleted_ts, prev?.thread_ts);
        }
        case "message_replied":
          return messageItems(channel, event.message?.ts, event.message?.thread_ts ?? event.message?.ts);
        case "channel_join":
        case "channel_leave":
        case "group_join":
        case "group_leave":
          return []; // membership arrives as member_joined_channel / member_left_channel
        default:
          return messageItems(channel, event.ts, event.thread_ts);
      }
    }
    case "channel_deleted":
    case "group_deleted":
    case "channel_left":
    case "group_left":
      return channel ? [{ k: "channel_deleted", c: channel }] : [];
    case "member_joined_channel":
      return channel && event.user ? [{ k: "member_joined", c: channel, u: event.user }] : [];
    case "member_left_channel":
      return channel ? [{ k: "acl", c: channel }] : [];
    case "channel_unarchive":
    case "group_unarchive":
      return channel ? [{ k: "channel", c: channel }] : [];
    case "file_deleted":
      return typeof event.file_id === "string" ? [{ k: "file_deleted", id: event.file_id }] : [];
    default:
      return [];
  }
}

/** Seconds a burst of events is collected before the sync runs (SLACK_EVENTS_DEBOUNCE_MS). */
export function slackEventsDebounceMs(): number {
  const v = Number(process.env.SLACK_EVENTS_DEBOUNCE_MS);
  return Number.isFinite(v) && v >= 0 && process.env.SLACK_EVENTS_DEBOUNCE_MS !== undefined ? v : 20_000;
}

async function indexingHandler(ctx: SlackEventContext): Promise<void> {
  const items = slackEventToPending(ctx.event);
  if (items.length === 0 || ctx.sources.length === 0) return;
  const { queueHintedSync } = await import("@/lib/jobs/register/slack-notion");
  const deletes = items.filter(i => i.k === "channel_deleted").map(i => String(i.c));
  for (const source of ctx.sources) {
    for (const channel of deletes) {
      // Remove a deleted channel's documents right away (the queued sync repeats it within its run).
      const externalIds = await documentExternalIds(source.id, { prefix: slackChannelPrefix(channel) });
      await deleteDocuments({ sourceId: source.id, externalIds });
    }
    await queueHintedSync(source, items, {
      debounceMs: slackEventsDebounceMs(),
      hint: { provider: "slack", eventType: ctx.event.type, eventId: ctx.envelope.event_id ?? null },
    });
  }
}
