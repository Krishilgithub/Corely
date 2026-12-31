/**
 * Microsoft Teams messages connector (CON-19, with CON-02/05/06/13 built in). This is ingestion; the
 * Noviant bot that answers inside Teams lives in lib/bots/teams.
 *
 * Channels (teams the person joined, standard/private/shared channels they can read): one document per
 * thread (root message + replies), pre-chunked per message with each message's own timestamp, like
 * Slack threads. Reading channel messages needs ChannelMessage.Read.All, which only a tenant admin can
 * grant: without it the run says "Ask your Microsoft 365 admin to approve Noviant" (chats still sync;
 * when chats fail too the run fails with that message).
 *  - Full listing (first run, weekly): /teams/{id}/channels/{id}/messages/delta filtered to the lookback.
 *  - Incremental: the stored deltaLink (new/edited/deleted roots). Replies do not touch the root in delta,
 *    so roots active in the last 7 days ("hot", ≤ 30 per channel) are re-read every run, and change
 *    notifications name the exact thread (hint / cursor.pendingResources).
 * Chats (1:1, group and meeting chats): one document per chat per UTC day, chunked per message.
 *  - /chats/{id}/messages ordered by createdDateTime desc back to the lookback (full), or by
 *    lastModifiedDateTime with `gt <watermark>` (incremental: edits, deletions, new messages) and the
 *    affected days rebuilt. Chats whose lastUpdatedDateTime has not moved are skipped.
 *
 * Access (CON-02): standard channels → the team's members (TeamMember.Read.All); private and shared
 * channels → the channel's members (ChannelMember.Read.All); chats → the chat's members. Each member is
 * an external_user (Entra object id, provider "microsoft") plus their email. Membership we cannot read
 * restricts the document to the connected person.
 * Lookback: Source.config.lookbackDays, else MICROSOFT_TEAMS_LOOKBACK_DAYS, else 180 days.
 */
import { prisma } from "@/lib/db";
import type { ConnectorSync, ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { deleteDocuments, purgeUnseen, upsertDocument, type AccessPrincipal, type ChunkInput, type DocumentAccessInput } from "@/modules/sources/pipeline";
import { normalizeEmail } from "@/lib/document-access";
import {
  ADMIN_CONSENT_MESSAGE,
  configOf,
  cursorOf,
  DeltaExpiredError,
  GraphClient,
  graphClientForSource,
  hasAllScopes,
  htmlToText,
  isForbidden,
  isNotFound,
  loadMicrosoftSource,
  lookbackDays,
  mapPool,
  mergeSyncCursor,
  MicrosoftAdminConsentError,
  MicrosoftReconnectError,
  MICROSOFT_PROVIDER,
  shortError,
} from "./microsoft-graph";
import { ensureGraphSubscriptionsQuietly } from "./microsoft-subscriptions";

export const DEFAULT_LOOKBACK_DAYS = 180;
export const FULL_RESYNC_MS = 7 * 24 * 3600_000;
const HOT_WINDOW_MS = 7 * 24 * 3600_000;
const MAX_HOT_PER_CHANNEL = 30;
const MAX_CHATS = 500;
const MAX_REPLIES = 1000;
const MAX_CHAT_PAGES = 40;
const MAX_MESSAGE_CHUNK_CHARS = 3_500;
const CONCURRENCY = 2;

export function maxTeamsSubscriptions(): number {
  const n = Number(process.env.MICROSOFT_TEAMS_MAX_SUBSCRIPTIONS);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 200) : 20;
}

// ── Types ────────────────────────────────────────────────────────────────────

export interface TeamsMessage {
  id: string;
  replyToId?: string | null;
  messageType?: string | null;
  createdDateTime?: string | null;
  lastModifiedDateTime?: string | null;
  deletedDateTime?: string | null;
  subject?: string | null;
  webUrl?: string | null;
  from?: { user?: { id?: string | null; displayName?: string | null } | null; application?: { displayName?: string | null } | null } | null;
  body?: { contentType?: string | null; content?: string | null } | null;
  attachments?: Array<{ name?: string | null; contentType?: string | null }> | null;
  "@removed"?: { reason?: string } | null;
}

export interface TeamsMember {
  userId?: string | null;
  email?: string | null;
  displayName?: string | null;
}

interface Team {
  id: string;
  displayName?: string;
}

interface Channel {
  id: string;
  displayName?: string;
  membershipType?: "standard" | "private" | "shared" | string;
  webUrl?: string;
}

interface Chat {
  id: string;
  topic?: string | null;
  chatType?: string;
  webUrl?: string | null;
  lastUpdatedDateTime?: string | null;
  members?: TeamsMember[];
}

interface HotRoot {
  id: string;
  /** Last activity (ISO). */
  at: string;
}

export interface TeamsCursor {
  channels?: Record<string, { deltaLink?: string; hot?: HotRoot[]; teamId?: string; lastActivity?: string }>;
  /** Watermark (latest lastModifiedDateTime / lastUpdatedDateTime seen) per chat. */
  chats?: Record<string, string>;
  fullSyncedAt?: string;
  lookbackDays?: number;
  pendingResources?: string[];
}

export const threadExternalId = (channelId: string, rootId: string) => `teams:${channelId}:thread:${rootId}`;
export const chatDayExternalId = (chatId: string, day: string) => `teams:chat:${chatId}:day:${day}`;

// ── Formatting (pure, unit-tested) ────────────────────────────────────────────

export function authorOf(m: TeamsMessage): string {
  return m.from?.user?.displayName?.trim() || m.from?.application?.displayName?.trim() || "Unknown";
}

/** Plain text of a message: HTML body → text, plus the names of shared files. */
export function messageText(m: TeamsMessage): string {
  const raw = m.body?.content ?? "";
  const text = (m.body?.contentType ?? "html").toLowerCase() === "html" ? htmlToText(raw) : raw.trim();
  const files = (m.attachments ?? [])
    .filter(a => a.contentType === "reference" && a.name)
    .map(a => `[File: ${a.name}]`);
  const subject = m.subject?.trim() ? `${m.subject.trim()}\n` : "";
  return [subject + text, ...files].filter(Boolean).join("\n").trim();
}

/** A real, visible user message (not a system event, not deleted, not empty). */
export function isContentMessage(m: TeamsMessage): boolean {
  if (m["@removed"] || m.deletedDateTime) return false;
  if (m.messageType && m.messageType !== "message") return false;
  return messageText(m).length > 0;
}

function time(m: TeamsMessage): number {
  return Date.parse(m.createdDateTime ?? "") || 0;
}

function activity(m: TeamsMessage): number {
  return Math.max(time(m), Date.parse(m.lastModifiedDateTime ?? "") || 0);
}

export function dayOf(iso: string | null | undefined): string {
  return (iso ?? "").slice(0, 10);
}

function formatTime(m: TeamsMessage): string {
  return m.createdDateTime ? `${m.createdDateTime.replace("T", " ").slice(0, 16)} UTC` : "unknown time";
}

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

function messageChunks(messages: TeamsMessage[], header: (m: TeamsMessage) => string): ChunkInput[] {
  const chunks: ChunkInput[] = [];
  for (const m of messages) {
    const parts = splitLong(messageText(m));
    const at = time(m) ? new Date(time(m)) : null;
    parts.forEach((part, i) =>
      chunks.push({
        content: `${header(m)}${parts.length > 1 ? ` (part ${i + 1}/${parts.length})` : ""}\n${part}`,
        sourceUpdatedAt: at,
        metadata: { messageId: m.id, author: authorOf(m), ...(m.from?.user?.id ? { authorId: m.from.user.id } : {}), url: m.webUrl ?? null },
      })
    );
  }
  return chunks;
}

function snippet(text: string, max = 80): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

export interface BuiltTeamsDocument {
  externalId: string;
  title: string;
  url: string | null;
  fileType: string;
  chunks: ChunkInput[];
  sourceUpdatedAt: Date;
  metadata: Record<string, unknown>;
}

export interface ChannelContext {
  teamId: string;
  teamName: string;
  channelId: string;
  channelName: string;
  membershipType: string;
  webUrl?: string | null;
}

/** A channel thread (root first, then replies by time) as one pre-chunked document. Null when empty. */
export function buildThreadDocument(root: TeamsMessage, replies: TeamsMessage[], ctx: ChannelContext): BuiltTeamsDocument | null {
  const label = `${ctx.teamName} › ${ctx.channelName}`;
  const content = [root, ...[...replies].sort((a, b) => time(a) - time(b))].filter(isContentMessage);
  if (!content.length) return null;
  const chunks = messageChunks(content, m => `${label} · ${m.id === root.id ? "thread" : "reply"} · ${authorOf(m)} · ${formatTime(m)}`);
  const rootText = isContentMessage(root) ? messageText(root) : "";
  const last = Math.max(...content.map(activity));
  return {
    externalId: threadExternalId(ctx.channelId, root.id),
    title: `${label}: ${rootText ? `"${snippet(rootText)}"` : `thread ${formatTime(root)}`}`,
    url: root.webUrl ?? ctx.webUrl ?? null,
    fileType: "teams_channel",
    chunks,
    sourceUpdatedAt: new Date(last || Date.now()),
    metadata: {
      provider: MICROSOFT_PROVIDER,
      source_type: "microsoft_teams",
      scopes: [{ type: "channel", id: ctx.channelId, name: label }],
      kind: "thread",
      team_id: ctx.teamId,
      channel_id: ctx.channelId,
      channel_name: ctx.channelName,
      team_name: ctx.teamName,
      membership_type: ctx.membershipType,
      root_id: root.id,
      message_count: content.length,
      participants: [...new Set(content.map(authorOf))].slice(0, 50),
      first_message_at: content[0].createdDateTime ?? null,
      ...(ctx.membershipType !== "standard" ? { private: true } : {}),
    },
  };
}

export interface ChatContext {
  chatId: string;
  label: string;
  chatType: string;
  webUrl?: string | null;
}

/** One chat's messages of one UTC day as one pre-chunked document. Null when empty. */
export function buildChatDayDocument(day: string, messages: TeamsMessage[], ctx: ChatContext): BuiltTeamsDocument | null {
  const content = messages.filter(m => isContentMessage(m) && dayOf(m.createdDateTime) === day).sort((a, b) => time(a) - time(b));
  if (!content.length) return null;
  return {
    externalId: chatDayExternalId(ctx.chatId, day),
    title: `${ctx.label} · ${day}`,
    url: ctx.webUrl ?? null,
    fileType: "teams_chat",
    chunks: messageChunks(content, m => `${ctx.label} · ${authorOf(m)} · ${formatTime(m)}`),
    sourceUpdatedAt: new Date(Math.max(...content.map(activity))),
    metadata: {
      provider: MICROSOFT_PROVIDER,
      source_type: "microsoft_teams",
      scopes: [{ type: "channel", id: ctx.chatId, name: ctx.label }],
      kind: "chat_day",
      chat_id: ctx.chatId,
      chat_type: ctx.chatType,
      day,
      message_count: content.length,
      participants: [...new Set(content.map(authorOf))].slice(0, 50),
      private: true,
    },
  };
}

/** The UTC days the messages were written on (deleted ones included: their day must be rebuilt). */
export function daysOf(messages: TeamsMessage[]): Set<string> {
  return new Set(messages.map(m => dayOf(m.createdDateTime)).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)));
}

export function chatLabel(chat: Chat, ownerId: string | null): string {
  if (chat.topic?.trim()) return chat.topic.trim();
  const others = (chat.members ?? []).filter(m => m.userId !== ownerId).map(m => m.displayName || m.email).filter(Boolean) as string[];
  if (chat.chatType === "meeting") return `Meeting chat${others.length ? ` with ${others.slice(0, 4).join(", ")}` : ""}`;
  return others.length ? `Chat with ${others.slice(0, 4).join(", ")}${others.length > 4 ? ` +${others.length - 4}` : ""}` : "Chat";
}

/** Members → principals (Entra id + email), plus the connected person. */
export function membersToAccess(members: TeamsMember[] | null, owner: { id: string; email: string | null }): DocumentAccessInput {
  const principals = new Map<string, AccessPrincipal>();
  const add = (p: AccessPrincipal) => principals.set(`${p.type}:${p.id}`, p);
  for (const m of members ?? []) {
    if (m.userId) add({ type: "external_user", id: m.userId, provider: MICROSOFT_PROVIDER });
    const e = normalizeEmail(m.email);
    if (e) add({ type: "email", id: e });
  }
  add({ type: "external_user", id: owner.id, provider: MICROSOFT_PROVIDER });
  const e = normalizeEmail(owner.email);
  if (e) add({ type: "email", id: e });
  return { mode: "restricted", principals: [...principals.values()] };
}

export type TeamsResourceRef =
  | { kind: "channel"; teamId: string; channelId: string; messageId: string }
  | { kind: "chat"; chatId: string; messageId: string | null };

/**
 * Notification resources: "teams('T')/channels('C')/messages('M')[/replies('R')]" (also the
 * "teams/T/channels/C/messages/M" form) and "chats('X')/messages('M')". Replies map to their root M.
 */
export function parseTeamsResource(resource: string): TeamsResourceRef | null {
  const part = (name: string) => new RegExp(`${name}(?:\\('([^']+)'\\)|/([^/(]+))`, "i");
  const pick = (re: RegExp) => {
    const m = resource.match(re);
    return m ? decodeURIComponent(m[1] ?? m[2]) : null;
  };
  const teamId = pick(part("teams"));
  const channelId = pick(part("channels"));
  const messageId = pick(part("messages"));
  if (teamId && channelId && messageId) return { kind: "channel", teamId, channelId, messageId };
  const chatId = pick(part("chats"));
  if (chatId) return { kind: "chat", chatId, messageId };
  return null;
}

// ── Run state ────────────────────────────────────────────────────────────────

interface TeamsRun {
  client: GraphClient;
  sourceId: string;
  runId: string;
  owner: { id: string; email: string | null };
  cutoff: number;
  full: boolean;
  toDelete: Set<string>;
  failures: number;
  /** Listing errors that make a purge unsafe (transient, not consent). */
  incomplete: boolean;
  channelConsentMissing: boolean;
  membershipConsentMissing: boolean;
  chatsDenied: boolean;
  chatsSynced: number;
  channelsSynced: number;
}

async function upsertBuilt(run: TeamsRun, doc: BuiltTeamsDocument, access: DocumentAccessInput) {
  await upsertDocument({
    runId: run.runId,
    sourceId: run.sourceId,
    externalId: doc.externalId,
    title: doc.title,
    url: doc.url,
    fileType: doc.fileType,
    content: "",
    chunks: doc.chunks,
    sourceUpdatedAt: doc.sourceUpdatedAt,
    access,
    metadata: doc.metadata,
  });
}

// ── Members ──────────────────────────────────────────────────────────────────

async function listMembers(run: TeamsRun, url: string): Promise<TeamsMember[] | null> {
  try {
    return await run.client.collect<TeamsMember>(url, { max: 10_000 });
  } catch (err) {
    if (err instanceof MicrosoftReconnectError) throw err;
    if (isForbidden(err)) {
      run.membershipConsentMissing = true;
      return null;
    }
    if (isNotFound(err)) return null;
    throw err;
  }
}

// ── Channels ─────────────────────────────────────────────────────────────────

function initialChannelDelta(teamId: string, channelId: string, cutoff: number): string {
  const since = new Date(cutoff).toISOString().replace(/\.\d{3}Z$/, "Z");
  return `/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages/delta?$filter=${encodeURIComponent(`lastModifiedDateTime gt ${since}`)}`;
}

async function indexThread(run: TeamsRun, ctx: ChannelContext, root: TeamsMessage, access: DocumentAccessInput): Promise<number | null> {
  const base = `/teams/${encodeURIComponent(ctx.teamId)}/channels/${encodeURIComponent(ctx.channelId)}/messages/${encodeURIComponent(root.id)}`;
  let replies: TeamsMessage[] = [];
  try {
    replies = await run.client.collect<TeamsMessage>(`${base}/replies?$top=50`, { max: MAX_REPLIES });
  } catch (err) {
    if (err instanceof MicrosoftReconnectError) throw err;
    if (!isNotFound(err)) {
      run.failures++;
      console.warn(`[Teams] Replies of a thread failed: ${shortError(err)}`);
      return null;
    }
  }
  const doc = buildThreadDocument(root, replies, ctx);
  if (!doc || (time(root) && Math.max(time(root), ...replies.map(activity)) < run.cutoff)) {
    run.toDelete.add(threadExternalId(ctx.channelId, root.id));
    return null;
  }
  await upsertBuilt(run, doc, access);
  return doc.sourceUpdatedAt.getTime();
}

async function syncChannel(
  run: TeamsRun,
  team: Team,
  channel: Channel,
  access: DocumentAccessInput,
  state: { deltaLink?: string; hot?: HotRoot[] },
  forcedRoots: Set<string>
): Promise<{ deltaLink?: string; hot: HotRoot[]; lastActivity?: string } | null> {
  const ctx: ChannelContext = {
    teamId: team.id,
    teamName: team.displayName || "Team",
    channelId: channel.id,
    channelName: channel.displayName || "Channel",
    membershipType: channel.membershipType || "standard",
    webUrl: channel.webUrl,
  };
  const roots = new Map<string, TeamsMessage>();
  const collect = async (items: TeamsMessage[]) => {
    for (const m of items) {
      if (m.replyToId) continue;
      if (m["@removed"] || m.deletedDateTime) {
        run.toDelete.add(threadExternalId(channel.id, m.id));
        roots.delete(m.id);
        continue;
      }
      roots.set(m.id, m);
    }
  };

  let deltaLink: string | null = null;
  const start = !run.full && state.deltaLink ? state.deltaLink : initialChannelDelta(team.id, channel.id, run.cutoff);
  try {
    try {
      deltaLink = await run.client.delta<TeamsMessage>(start, collect);
    } catch (err) {
      if (!(err instanceof DeltaExpiredError) || start !== state.deltaLink) throw err;
      deltaLink = await run.client.delta<TeamsMessage>(initialChannelDelta(team.id, channel.id, run.cutoff), collect);
    }
  } catch (err) {
    if (err instanceof MicrosoftReconnectError) throw err;
    if (isForbidden(err)) {
      run.channelConsentMissing = true;
      return null;
    }
    if (isNotFound(err)) return null; // channel deleted meanwhile
    run.failures++;
    run.incomplete = true;
    console.warn(`[Teams] Channel ${channel.id.slice(0, 16)}… failed: ${shortError(err)}`);
    return { deltaLink: state.deltaLink, hot: state.hot ?? [] };
  }

  // Threads to re-read although their root did not change: recently active ones and notified ones.
  const now = Date.now();
  const extra = new Set<string>(forcedRoots);
  if (!run.full) for (const h of state.hot ?? []) if (now - Date.parse(h.at) < HOT_WINDOW_MS) extra.add(h.id);
  for (const id of extra) {
    if (roots.has(id)) continue;
    try {
      const root = await run.client.get<TeamsMessage>(
        `/teams/${encodeURIComponent(team.id)}/channels/${encodeURIComponent(channel.id)}/messages/${encodeURIComponent(id)}`
      );
      if (root.deletedDateTime) run.toDelete.add(threadExternalId(channel.id, id));
      else if (!root.replyToId) roots.set(id, root);
    } catch (err) {
      if (err instanceof MicrosoftReconnectError) throw err;
      if (isNotFound(err)) run.toDelete.add(threadExternalId(channel.id, id));
      else run.failures++;
    }
  }

  const hot = new Map<string, HotRoot>();
  for (const h of state.hot ?? []) if (now - Date.parse(h.at) < HOT_WINDOW_MS) hot.set(h.id, h);
  let lastActivity = 0;
  await mapPool([...roots.values()], CONCURRENCY, async root => {
    const at = await indexThread(run, ctx, root, access);
    if (at === null) {
      hot.delete(root.id);
      return;
    }
    lastActivity = Math.max(lastActivity, at);
    if (now - at < HOT_WINDOW_MS) hot.set(root.id, { id: root.id, at: new Date(at).toISOString() });
  });
  run.channelsSynced++;
  const hotList = [...hot.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, MAX_HOT_PER_CHANNEL);
  return {
    deltaLink: deltaLink ?? state.deltaLink,
    hot: hotList,
    lastActivity: lastActivity ? new Date(lastActivity).toISOString() : hotList[0]?.at,
  };
}

// ── Chats ────────────────────────────────────────────────────────────────────

/** Messages of a chat created at or after `since`, newest first, at most MAX_CHAT_PAGES pages. */
async function chatMessagesSince(client: GraphClient, chatId: string, since: number): Promise<TeamsMessage[]> {
  const out: TeamsMessage[] = [];
  let next: string | undefined = `/chats/${encodeURIComponent(chatId)}/messages?$top=50&$orderby=createdDateTime desc`;
  for (let page = 0; next && page < MAX_CHAT_PAGES; page++) {
    const res: { value?: TeamsMessage[]; "@odata.nextLink"?: string } = await client.get(next);
    let older = false;
    for (const m of res.value ?? []) {
      if (time(m) && time(m) < since) {
        older = true;
        continue;
      }
      out.push(m);
    }
    next = older ? undefined : res["@odata.nextLink"];
  }
  return out;
}

/** Messages changed (created, edited, deleted) after `watermark`. */
async function chatMessagesChangedAfter(client: GraphClient, chatId: string, watermark: string): Promise<TeamsMessage[]> {
  return client.collect<TeamsMessage>(
    `/chats/${encodeURIComponent(chatId)}/messages?$top=50&$orderby=lastModifiedDateTime desc&$filter=${encodeURIComponent(`lastModifiedDateTime gt ${watermark}`)}`,
    { max: 5000 }
  );
}

function dayStart(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

async function syncChat(run: TeamsRun, chat: Chat, watermark: string | null, forced: boolean): Promise<string | null> {
  const updated = chat.lastUpdatedDateTime ?? null;
  if (!run.full && watermark && updated && Date.parse(updated) <= Date.parse(watermark) && !forced) return watermark;
  if (updated && Date.parse(updated) < run.cutoff && !watermark) return updated; // nothing in the window

  const ctx: ChatContext = { chatId: chat.id, label: chatLabel(chat, run.owner.id), chatType: chat.chatType ?? "group", webUrl: chat.webUrl };
  const access = membersToAccess(chat.members ?? null, run.owner);
  let newest = watermark ? Date.parse(watermark) : 0;

  let affected: Set<string>;
  let messages: TeamsMessage[];
  if (run.full || !watermark) {
    messages = await chatMessagesSince(run.client, chat.id, run.cutoff);
    affected = daysOf(messages);
  } else {
    const changed = await chatMessagesChangedAfter(run.client, chat.id, watermark);
    if (!changed.length) return updated && Date.parse(updated) > newest ? updated : watermark;
    affected = daysOf(changed);
    changed.forEach(m => (newest = Math.max(newest, activity(m))));
    const earliest = Math.min(...[...affected].map(dayStart));
    messages = await chatMessagesSince(run.client, chat.id, Math.max(run.cutoff, earliest));
  }
  for (const m of messages) newest = Math.max(newest, activity(m));

  for (const day of affected) {
    if (dayStart(day) + 86_400_000 < run.cutoff) continue;
    const doc = buildChatDayDocument(day, messages, ctx);
    if (doc) await upsertBuilt(run, doc, access);
    else run.toDelete.add(chatDayExternalId(chat.id, day));
  }
  run.chatsSynced++;
  if (updated) newest = Math.max(newest, Date.parse(updated) || 0);
  return newest ? new Date(newest).toISOString() : watermark;
}

// ── Entry point ───────────────────────────────────────────────────────────────

function hintResources(hint: unknown): string[] {
  const resources = (hint as { resources?: unknown } | null)?.resources;
  return Array.isArray(resources) ? resources.filter((r): r is string => typeof r === "string").slice(0, 500) : [];
}

export const syncMicrosoftTeams: ConnectorSync = async (sourceId: string, ctx: ConnectorSyncContext) => {
  const source = await loadMicrosoftSource(sourceId, "microsoft_teams");
  const client = await graphClientForSource(source);
  const config = configOf(source);
  const me = await client.get<{ id: string; mail?: string | null; userPrincipalName?: string | null }>("/me?$select=id,mail,userPrincipalName");
  const owner = { id: me.id, email: normalizeEmail(me.mail) ?? normalizeEmail(config.email as string | undefined) };

  const cursor = cursorOf<TeamsCursor>(source);
  const days = lookbackDays(config, "MICROSOFT_TEAMS_LOOKBACK_DAYS", DEFAULT_LOOKBACK_DAYS);
  const fullSyncedAt = cursor.fullSyncedAt ? Date.parse(cursor.fullSyncedAt) : NaN;
  const full = !Number.isFinite(fullSyncedAt) || Date.now() - fullSyncedAt > FULL_RESYNC_MS || cursor.lookbackDays !== days;

  const pending = [...new Set([...(cursor.pendingResources ?? []), ...hintResources(ctx.hint)])];
  const forcedRoots = new Map<string, Set<string>>();
  const forcedChats = new Set<string>();
  for (const r of pending) {
    const ref = parseTeamsResource(r);
    if (ref?.kind === "channel") {
      const set = forcedRoots.get(ref.channelId) ?? new Set<string>();
      set.add(ref.messageId);
      forcedRoots.set(ref.channelId, set);
    } else if (ref?.kind === "chat") forcedChats.add(ref.chatId);
  }

  const run: TeamsRun = {
    client,
    sourceId,
    runId: ctx.runId,
    owner,
    cutoff: Date.now() - days * 86_400_000,
    full,
    toDelete: new Set(),
    failures: 0,
    incomplete: false,
    channelConsentMissing: false,
    membershipConsentMissing: false,
    chatsDenied: false,
    chatsSynced: 0,
    channelsSynced: 0,
  };

  // ── Channels ──
  const channelState: NonNullable<TeamsCursor["channels"]> = {};
  const scopes = Array.isArray(config.scopes) ? config.scopes : null;
  // Sources whose token lacks the admin-only scope can skip the calls that would 403.
  if (scopes && !hasAllScopes(scopes, ["ChannelMessage.Read.All"])) run.channelConsentMissing = true;
  if (!run.channelConsentMissing) {
    let teams: Team[] = [];
    try {
      teams = await client.collect<Team>("/me/joinedTeams?$select=id,displayName");
    } catch (err) {
      if (err instanceof MicrosoftReconnectError) throw err;
      if (!isForbidden(err)) throw err;
      run.channelConsentMissing = true;
    }
    for (const team of teams) {
      let channels: Channel[];
      try {
        channels = await client.collect<Channel>(`/teams/${encodeURIComponent(team.id)}/channels?$select=id,displayName,membershipType,webUrl`);
      } catch (err) {
        if (err instanceof MicrosoftReconnectError) throw err;
        if (isForbidden(err) || isNotFound(err)) continue;
        run.failures++;
        run.incomplete = true;
        continue;
      }
      let teamMembers: TeamsMember[] | null | undefined;
      for (const channel of channels) {
        if (run.channelConsentMissing) break;
        let members: TeamsMember[] | null;
        if ((channel.membershipType ?? "standard") === "standard") {
          if (teamMembers === undefined) teamMembers = await listMembers(run, `/teams/${encodeURIComponent(team.id)}/members?$top=999`);
          members = teamMembers;
        } else {
          members = await listMembers(run, `/teams/${encodeURIComponent(team.id)}/channels/${encodeURIComponent(channel.id)}/members?$top=999`);
        }
        const access = membersToAccess(members, owner);
        const prev = full ? {} : cursor.channels?.[channel.id] ?? {};
        const state = await syncChannel(run, team, channel, access, prev, forcedRoots.get(channel.id) ?? new Set());
        if (state) channelState[channel.id] = { ...state, teamId: team.id };
      }
    }
  }

  // ── Chats ──
  const chatState: Record<string, string> = {};
  let chats: Chat[] = [];
  try {
    chats = await client.collect<Chat>("/me/chats?$expand=members&$top=50", { max: MAX_CHATS });
  } catch (err) {
    if (err instanceof MicrosoftReconnectError) throw err;
    if (!isForbidden(err)) throw err;
    run.chatsDenied = true;
  }
  await mapPool(chats, CONCURRENCY, async chat => {
    const watermark = full ? null : cursor.chats?.[chat.id] ?? null;
    try {
      const next = await syncChat(run, chat, watermark, forcedChats.has(chat.id));
      if (next) chatState[chat.id] = next;
    } catch (err) {
      if (err instanceof MicrosoftReconnectError) throw err;
      if (isForbidden(err)) return;
      run.failures++;
      run.incomplete = true;
      if (watermark) chatState[chat.id] = watermark;
      console.warn(`[Teams] Chat ${chat.id.slice(0, 16)}… failed: ${shortError(err)}`);
    }
  });

  if (run.channelConsentMissing && (run.chatsDenied || (chats.length > 0 && run.chatsSynced === 0 && run.failures > 0))) {
    throw new MicrosoftAdminConsentError();
  }

  // ── Finish ──
  if (full && !run.incomplete) await purgeUnseen({ runId: ctx.runId, sourceId });
  if (run.toDelete.size) await deleteDocuments({ runId: ctx.runId, sourceId, externalIds: [...run.toDelete] });

  // Notifications consumed by this run are cleared; ones that arrived meanwhile stay.
  const latest = cursorOf<TeamsCursor>((await prisma.source.findUnique({ where: { id: sourceId }, select: { syncCursor: true } })) ?? source);
  const remaining = (latest.pendingResources ?? []).filter(r => !pending.includes(r));
  await mergeSyncCursor(sourceId, {
    channels: run.channelConsentMissing && !full ? cursor.channels ?? {} : channelState,
    chats: { ...(full ? {} : cursor.chats ?? {}), ...chatState },
    lookbackDays: days,
    fullSyncedAt: full && !run.incomplete ? new Date().toISOString() : cursor.fullSyncedAt,
    pendingResources: remaining.length ? remaining : undefined,
  });

  // Change notifications for the most active channels and chats (Teams subscriptions last one hour).
  const candidates: Array<{ resource: string; at: number }> = [];
  for (const [channelId, s] of Object.entries(channelState)) {
    if (s.teamId) candidates.push({ resource: `teams/${s.teamId}/channels/${channelId}/messages`, at: Date.parse(s.lastActivity ?? "") || 0 });
  }
  for (const chat of chats) candidates.push({ resource: `chats/${chat.id}/messages`, at: Date.parse(chat.lastUpdatedDateTime ?? "") || 0 });
  const resources = candidates
    .filter(c => Date.now() - c.at < 30 * 86_400_000)
    .sort((a, b) => b.at - a.at)
    .slice(0, maxTeamsSubscriptions())
    .map(c => c.resource);
  await ensureGraphSubscriptionsQuietly(client, source, resources);

  return teamsSummary(run);
};

function teamsSummary(run: TeamsRun): ConnectorSyncResult {
  const parts: string[] = [];
  if (run.channelConsentMissing) parts.push(`${ADMIN_CONSENT_MESSAGE} Chats were synced.`);
  else if (run.membershipConsentMissing) parts.push("Team and channel members could not be read (TeamMember.Read.All / ChannelMember.Read.All need admin consent), so channel messages are visible only to you in Noviant");
  if (run.failures) parts.push(`${run.failures} thread${run.failures === 1 ? "" : "s"} or chat${run.failures === 1 ? "" : "s"} could not be read and will be retried`);
  if (!parts.length) return {};
  return { status: run.channelConsentMissing || run.failures ? "partial" : undefined, error: parts.join(" ").slice(0, 480) };
}
