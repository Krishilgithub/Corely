/**
 * Pure Slack helpers (no I/O, unit-tested): timestamps, document ids, message text, and how
 * messages become documents (CON-09, AI-13).
 *
 * Document model:
 *  - one document per THREAD (root + replies): externalId `slack:<channel>:thread:<root ts>`
 *  - one document per CHANNEL-DAY (UTC) of messages that are not part of a thread:
 *    externalId `slack:<channel>:day:<YYYY-MM-DD>`
 *  - one document per indexed FILE shared in the channel: `slack:<channel>:file:<file id>`
 * Message documents are pre-chunked: one chunk per message (long messages split), each with the
 * message's own time as `sourceUpdatedAt`, so freshness and citations point at the message.
 */
import type { ChunkInput } from "@/modules/sources/pipeline";
import type { SlackChannel, SlackMessage } from "./slack-api";

// ── Timestamps ───────────────────────────────────────────────────────────────

/** Compare Slack ts strings ("1700000000.000100") without float rounding. */
export function cmpTs(a: string | null | undefined, b: string | null | undefined): number {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const [as, af = ""] = a.split(".");
  const [bs, bf = ""] = b.split(".");
  const sec = Number(as) - Number(bs);
  if (sec !== 0) return sec < 0 ? -1 : 1;
  const fa = af.padEnd(6, "0");
  const fb = bf.padEnd(6, "0");
  return fa === fb ? 0 : fa < fb ? -1 : 1;
}

export function maxTs(...values: Array<string | null | undefined>): string | undefined {
  let best: string | undefined;
  for (const v of values) if (v && cmpTs(v, best) > 0) best = v;
  return best;
}

export function tsToDate(ts: string): Date {
  const [sec, frac = "0"] = ts.split(".");
  return new Date(Number(sec) * 1000 + Math.floor(Number(frac.padEnd(6, "0").slice(0, 6)) / 1000));
}

/** UTC day of a message, "YYYY-MM-DD". */
export function dayOf(ts: string): string {
  return tsToDate(ts).toISOString().slice(0, 10);
}

/** Slack ts of 00:00:00 UTC on `day`. */
export function dayStartTs(day: string): string {
  return `${Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000)}.000000`;
}

/** Last possible ts of `day` (for an inclusive `latest`). */
export function dayEndTs(day: string): string {
  return `${Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000) + 86_399}.999999`;
}

/** Ts `days` days before `ts`, rounded down to the start of that UTC day. */
export function lookbackTs(ts: string, days: number): string {
  const sec = Number(ts.split(".")[0]) - days * 86_400;
  return dayStartTs(new Date(sec * 1000).toISOString().slice(0, 10));
}

// ── Document ids ─────────────────────────────────────────────────────────────

export const slackThreadId = (channelId: string, rootTs: string) => `slack:${channelId}:thread:${rootTs}`;
export const slackDayId = (channelId: string, day: string) => `slack:${channelId}:day:${day}`;
export const slackFileDocId = (channelId: string, fileId: string) => `slack:${channelId}:file:${fileId}`;
export const slackChannelPrefix = (channelId: string) => `slack:${channelId}:`;

export function parseSlackExternalId(id: string): { channelId: string; kind: "thread" | "day" | "file"; key: string } | null {
  const m = /^slack:([A-Z0-9]+):(thread|day|file):(.+)$/.exec(id);
  return m ? { channelId: m[1], kind: m[2] as "thread" | "day" | "file", key: m[3] } : null;
}

// ── Messages ─────────────────────────────────────────────────────────────────

/** System messages that carry no knowledge. */
const SKIP_SUBTYPES = new Set([
  "channel_join", "channel_leave", "group_join", "group_leave", "channel_archive", "channel_unarchive",
  "group_archive", "group_unarchive", "bot_add", "bot_remove", "pinned_item", "unpinned_item",
  "reminder_add", "joiner_notification_for_inviter", "joiner_notification", "tombstone",
  "channel_convert_to_private", "channel_convert_to_public", "huddle_thread", "sh_room_created",
]);

export function isReply(m: SlackMessage): boolean {
  return Boolean(m.thread_ts && m.thread_ts !== m.ts);
}

/** A top-level message that has replies (its thread is its own document). */
export function isThreadRoot(m: SlackMessage): boolean {
  return !isReply(m) && (m.reply_count ?? 0) > 0;
}

export function hasContent(m: SlackMessage): boolean {
  if (m.hidden || (m.subtype && SKIP_SUBTYPES.has(m.subtype))) return false;
  return Boolean(m.text?.trim() || m.files?.length || m.attachments?.some(a => a.text || a.fallback || a.title));
}

/** Newest activity in a message (its own ts or its thread's latest reply). */
export function activityTs(m: SlackMessage): string {
  return maxTs(m.ts, m.latest_reply) ?? m.ts;
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">" };

/** Slack mrkdwn → readable plain text: mentions resolved, links unwrapped, entities decoded. */
export function renderSlackText(
  text: string,
  names: { user: (id: string) => string | undefined; channel?: (id: string) => string | undefined }
): string {
  return text
    .replace(/<@([UW][A-Z0-9]+)(?:\|([^>]+))?>/g, (_, id: string, label?: string) => `@${names.user(id) ?? label ?? id}`)
    .replace(/<#([CDG][A-Z0-9]+)(?:\|([^>]*))?>/g, (_, id: string, label?: string) => `#${label || names.channel?.(id) || id}`)
    .replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]+))?>/g, (_, label?: string) => label ?? "@group")
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, "@$1")
    .replace(/<!date\^\d+\^[^|>]*\|([^>]+)>/g, "$1")
    .replace(/<((?:https?|mailto):[^|>]+)\|([^>]+)>/g, (_, url: string, label: string) => (label === url ? url : `${label} (${url})`))
    .replace(/<((?:https?|mailto):[^>]+)>/g, "$1")
    .replace(/&(amp|lt|gt);/g, e => ENTITIES[e] ?? e)
    .trim();
}

/** User ids a message refers to (author + mentions), for name resolution before rendering. */
export function referencedUserIds(messages: SlackMessage[]): string[] {
  const ids = new Set<string>();
  for (const m of messages) {
    if (m.user) ids.add(m.user);
    for (const match of (m.text ?? "").matchAll(/<@([UW][A-Z0-9]+)/g)) ids.add(match[1]);
  }
  return [...ids];
}

export interface NameLookup {
  user: (id: string) => string | undefined;
  channel?: (id: string) => string | undefined;
}

export function authorName(m: SlackMessage, names: NameLookup): string {
  if (m.user) return names.user(m.user) ?? m.user;
  return m.bot_profile?.name ?? m.username ?? (m.bot_id ? "bot" : "unknown");
}

/** The text of one message: body, attachment text and the names of shared files. */
export function messageBody(m: SlackMessage, names: NameLookup): string {
  const parts: string[] = [];
  if (m.text?.trim()) parts.push(renderSlackText(m.text, names));
  for (const a of m.attachments ?? []) {
    const t = [a.pretext, a.title, a.text ?? a.fallback].filter(Boolean).join(" — ");
    if (t.trim()) parts.push(renderSlackText(t, names));
  }
  for (const f of m.files ?? []) {
    if (f.mode === "tombstone") continue;
    parts.push(`[file: ${f.title || f.name || f.id}]`);
  }
  return parts.join("\n").trim();
}

export function formatTime(ts: string): string {
  return `${tsToDate(ts).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** "#general", "DM with Alice" or "Group DM: alice, bob". */
export function channelLabel(channel: SlackChannel, names: NameLookup): string {
  if (channel.is_im) return `DM with ${channel.user ? names.user(channel.user) ?? channel.user : "user"}`;
  if (channel.is_mpim) return `Group DM: ${(channel.name ?? "").replace(/^mpdm-/, "").replace(/-\d+$/, "").split("--").join(", ")}`;
  return `#${channel.name ?? channel.id}`;
}

/** Permalink: https://acme.slack.com/archives/C123/p1700000000000100[?thread_ts=…&cid=C123]. */
export function slackPermalink(teamUrl: string | null | undefined, channelId: string, ts: string, threadTs?: string): string | null {
  if (!teamUrl) return null;
  const base = teamUrl.endsWith("/") ? teamUrl : `${teamUrl}/`;
  const link = `${base}archives/${channelId}/p${ts.replace(".", "")}`;
  return threadTs && threadTs !== ts ? `${link}?thread_ts=${threadTs}&cid=${channelId}` : link;
}

/** Longest chunk (characters) before a single long message is split. */
export const MAX_MESSAGE_CHUNK_CHARS = 3_500;

function splitLong(text: string): string[] {
  if (text.length <= MAX_MESSAGE_CHUNK_CHARS) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > MAX_MESSAGE_CHUNK_CHARS) {
    let cut = rest.lastIndexOf("\n", MAX_MESSAGE_CHUNK_CHARS);
    if (cut < MAX_MESSAGE_CHUNK_CHARS / 2) cut = rest.lastIndexOf(" ", MAX_MESSAGE_CHUNK_CHARS);
    if (cut < MAX_MESSAGE_CHUNK_CHARS / 2) cut = MAX_MESSAGE_CHUNK_CHARS;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

export interface SlackDocContext {
  channel: SlackChannel;
  label: string;
  teamId?: string | null;
  teamUrl?: string | null;
  names: NameLookup;
}

export interface BuiltSlackDocument {
  externalId: string;
  title: string;
  url: string | null;
  fileType: string;
  chunks: ChunkInput[];
  sourceUpdatedAt: Date;
  metadata: Record<string, unknown>;
}

function messageChunks(messages: SlackMessage[], ctx: SlackDocContext, header: (m: SlackMessage) => string): ChunkInput[] {
  const chunks: ChunkInput[] = [];
  for (const m of messages) {
    const body = messageBody(m, ctx.names);
    if (!body) continue;
    const time = tsToDate(m.ts);
    const parts = splitLong(body);
    parts.forEach((part, i) =>
      chunks.push({
        content: `${header(m)}${parts.length > 1 ? ` (part ${i + 1}/${parts.length})` : ""}\n${part}`,
        sourceUpdatedAt: time,
        metadata: {
          messageTs: m.ts,
          author: authorName(m, ctx.names),
          ...(m.user ? { authorId: m.user } : {}),
          url: slackPermalink(ctx.teamUrl, ctx.channel.id, m.ts, m.thread_ts),
        },
      })
    );
  }
  return chunks;
}

function baseMetadata(ctx: SlackDocContext, kind: "thread" | "day") {
  return {
    provider: "slack",
    scopes: [{ type: "channel", id: ctx.channel.id, name: ctx.label }],
    kind,
    channelId: ctx.channel.id,
    channelName: ctx.label,
    ...(ctx.teamId ? { teamId: ctx.teamId } : {}),
    ...(ctx.channel.is_private || ctx.channel.is_im || ctx.channel.is_mpim ? { private: true } : {}),
  };
}

function participants(messages: SlackMessage[], names: NameLookup): string[] {
  return [...new Set(messages.map(m => authorName(m, names)))].slice(0, 50);
}

function snippet(text: string, max = 80): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** A thread (root first, then replies in order) as one pre-chunked document. Null when empty. */
export function buildThreadDocument(messages: SlackMessage[], ctx: SlackDocContext): BuiltSlackDocument | null {
  const ordered = [...messages].sort((a, b) => cmpTs(a.ts, b.ts));
  const root = ordered[0];
  if (!root) return null;
  const rootTs = root.thread_ts && cmpTs(root.thread_ts, root.ts) <= 0 ? root.thread_ts : root.ts;
  const content = ordered.filter(hasContent);
  const chunks = messageChunks(content, ctx, m =>
    `${ctx.label} · ${m.ts === rootTs ? "thread" : "reply"} · ${authorName(m, ctx.names)} · ${formatTime(m.ts)}`
  );
  if (chunks.length === 0) return null;
  const rootText = hasContent(root) ? messageBody(root, ctx.names) : "";
  const last = content[content.length - 1];
  return {
    externalId: slackThreadId(ctx.channel.id, rootTs),
    title: `${ctx.label}: ${rootText ? `"${snippet(rootText)}"` : `thread ${formatTime(rootTs)}`}`,
    url: slackPermalink(ctx.teamUrl, ctx.channel.id, rootTs),
    fileType: "slack_channel",
    chunks,
    sourceUpdatedAt: tsToDate(last.ts),
    metadata: {
      ...baseMetadata(ctx, "thread"),
      threadTs: rootTs,
      messageCount: content.length,
      participants: participants(content, ctx.names),
      firstMessageAt: tsToDate(content[0].ts).toISOString(),
    },
  };
}

/** The non-thread messages of one UTC day as one pre-chunked document. Null when empty. */
export function buildDayDocument(day: string, messages: SlackMessage[], ctx: SlackDocContext): BuiltSlackDocument | null {
  const content = messages.filter(m => !isReply(m) && !isThreadRoot(m) && hasContent(m)).sort((a, b) => cmpTs(a.ts, b.ts));
  const chunks = messageChunks(content, ctx, m => `${ctx.label} · ${authorName(m, ctx.names)} · ${formatTime(m.ts)}`);
  if (chunks.length === 0) return null;
  return {
    externalId: slackDayId(ctx.channel.id, day),
    title: `${ctx.label} · ${day}`,
    url: slackPermalink(ctx.teamUrl, ctx.channel.id, content[0].ts),
    fileType: "slack_channel",
    chunks,
    sourceUpdatedAt: tsToDate(content[content.length - 1].ts),
    metadata: {
      ...baseMetadata(ctx, "day"),
      day,
      messageCount: content.length,
      participants: participants(content, ctx.names),
    },
  };
}

/**
 * Split a channel's top-level history into thread roots and per-day buckets of plain messages.
 * Replies (also thread_broadcast copies) are skipped: they belong to their thread's document.
 */
export function groupHistory(history: SlackMessage[]): { threadRoots: SlackMessage[]; days: Map<string, SlackMessage[]> } {
  const threadRoots: SlackMessage[] = [];
  const days = new Map<string, SlackMessage[]>();
  for (const m of history) {
    if (isReply(m)) continue;
    if (isThreadRoot(m)) {
      threadRoots.push(m);
      continue;
    }
    if (!hasContent(m)) continue;
    const day = dayOf(m.ts);
    const bucket = days.get(day) ?? [];
    bucket.push(m);
    days.set(day, bucket);
  }
  return { threadRoots, days };
}
