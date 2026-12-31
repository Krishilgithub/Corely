/**
 * Slack connector (Wave 2, B2): CON-02, CON-05, CON-06, CON-09, CON-16, AI-13.
 *
 * Writes only through the ingestion pipeline; the `source.sync` job owns the SyncRun.
 *
 * Documents (see slack-format.ts): one per thread, one per channel-day of non-thread messages, one
 * per indexed file; message documents are pre-chunked per message with the message's own time.
 *
 * Channels: every conversation the bot is a member of (public, private, group DMs, DMs with the bot),
 * archived ones included. The bot never joins channels by itself; people invite it.
 *
 * Runs:
 *  - Channel PASS (first sync of a channel, and a periodic full resync, SLACK_FULL_RESYNC_HOURS,
 *    default weekly): reads the whole history newest→oldest, every thread, every file, then deletes
 *    the channel's documents that the pass did not see (deleted messages/threads/files). A pass that
 *    hits the run's time budget saves where it stopped (`pass.before`) and continues in a follow-up
 *    job; its sweep uses lastSeenAt >= pass start, so it is correct across several runs.
 *  - INCREMENTAL: history since the channel's latest ts minus a lookback (SLACK_THREAD_LOOKBACK_DAYS,
 *    default 7, aligned to UTC days) so new replies to recent threads are caught; rebuilds only the
 *    days and threads with new activity.
 *  - EVENTS (Events API → Source.syncCursor.pending, see slack-events.ts): rebuild exactly the
 *    thread/day that changed (posted, edited, deleted), backfill a channel the bot joined, refresh a
 *    private channel's members, drop a deleted channel or file.
 *  Every run also drops documents of channels the bot is no longer in (or that were deleted).
 *
 * Noviant's own messages (bot answers, approved workflow posts) are never indexed: they would come
 * back as sources for later answers (isOwnBotMessage: the installed bot's bot_id / bot user, or the
 * app id in SLACK_APP_ID).
 *
 * Access (CON-02): public channels follow the source ("source"); private channels, group DMs and DMs
 * are "restricted" to their members (external_user, provider "slack", plus their email when Slack
 * shares it). Members whose email matches a Noviant member of the workspace get an ExternalIdentity.
 */
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { isTransientError } from "@/lib/retry";
import type { ConnectorSync, ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import {
  upsertDocument,
  deleteDocuments,
  applyDocumentAccess,
  type AccessPrincipal,
  type DocumentAccessInput,
  type SyncTrigger,
} from "@/modules/sources/pipeline";
import { SlackClient, SlackApiError, SlackAuthError, type SlackChannel, type SlackMessage, type SlackUser } from "./slack-api";
import {
  activityTs,
  buildDayDocument,
  buildThreadDocument,
  channelLabel,
  cmpTs,
  dayEndTs,
  dayOf,
  dayStartTs,
  hasContent,
  isReply,
  isThreadRoot,
  lookbackTs,
  maxTs,
  parseSlackExternalId,
  referencedUserIds,
  slackChannelPrefix,
  slackDayId,
  slackFileDocId,
  slackThreadId,
  tsToDate,
  type NameLookup,
  type SlackDocContext,
} from "./slack-format";
import {
  appendPending,
  documentExternalIds,
  documentIdsFor,
  drainPending,
  errorMessage,
  patchCursor,
  patchCursorEntry,
  pendingFromHint,
  readCursor,
  reusableDocument,
  runStartedAt,
  SyncBudget,
  type PendingItem,
} from "./slack-notion-state";
import { documentFileType, downloadWithLimit, extractFileText, fileKindOf, maxFileBytes } from "./slack-notion-files";
import { findWorkspaceUserIdByEmail, linkExternalIdentity } from "./slack-notion-identity";

export interface SlackChannelState {
  /** Newest message/reply ts seen in this channel. */
  latestTs?: string;
  /** Start (run start) of the last completed full pass of this channel. */
  fullAt?: string;
  /** A full pass in progress: started at run start `startedAt`, resumes below `before`. */
  pass?: { startedAt: string; before?: string; maxTs?: string };
}

export interface SlackCursor {
  channels?: Record<string, SlackChannelState>;
  /** A workspace-wide full resync in progress (channels with fullAt < startedAt still need a pass). */
  fullPass?: { startedAt: string } | null;
  lastFullAt?: string;
  teamUrl?: string;
  botUserId?: string;
  botId?: string;
}

/** Noviant's own app in this Slack workspace: auth.test's bot user and bot id, plus SLACK_APP_ID. */
export interface OwnBotIdentity {
  botId?: string | null;
  botUserId?: string | null;
  appId?: string | null;
}

/**
 * A message Noviant itself posted (an answer from the Slack bot, an approved workflow post). These are
 * skipped so answers are never indexed back as sources. Other apps' bot messages are still indexed.
 */
export function isOwnBotMessage(m: SlackMessage, own: OwnBotIdentity): boolean {
  if (own.botId && m.bot_id === own.botId) return true;
  if (own.botUserId && m.user === own.botUserId) return true;
  const appId = m.app_id ?? m.bot_profile?.app_id;
  return Boolean(own.appId && appId === own.appId);
}

const HOUR = 3_600_000;

function envNumber(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/** Slack hosts files are downloaded from (with the bot token). */
const SLACK_FILE_HOSTS = ["files.slack.com"];

/** Slack error codes that mean "skip this conversation", not "fail the run". */
const CHANNEL_SKIP_CODES = new Set(["not_in_channel", "channel_not_found", "missing_scope", "is_archived", "method_not_supported_for_channel_type"]);

export interface SlackSyncDeps {
  client?: SlackClient;
  budget?: SyncBudget;
  /** Bot token (tests); by default the source's decrypted access token. */
  token?: string;
}

export const syncSlack: ConnectorSync = (sourceId, ctx) => runSlackSync(sourceId, ctx);

export async function runSlackSync(sourceId: string, ctx: ConnectorSyncContext, deps: SlackSyncDeps = {}): Promise<ConnectorSyncResult | void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, accessToken: true, config: true },
  });
  if (!source) return;
  if (!source.accessToken) throw new Error("Slack is not connected (no access token). Reconnect Slack from the Sources page.");

  const token = deps.token ?? decrypt(source.accessToken);
  const pending = [...(await drainPending(sourceId)), ...pendingFromHint(ctx.hint)];
  try {
    const client = deps.client ?? new SlackClient({ token });
    const sync = new SlackSync(source, token, client, ctx, pending, deps.budget ?? new SyncBudget());
    return await sync.run();
  } catch (err) {
    // Keep the targeted work for the retry.
    if (pending.length > 0) await appendPending([sourceId], pending).catch(() => undefined);
    throw err;
  }
}

interface ChannelCtx extends SlackDocContext {
  access: DocumentAccessInput;
}

class SlackSync {
  private cursor: SlackCursor = {};
  private states: Record<string, SlackChannelState> = {};
  private runStart = new Date();
  private teamUrl: string | null = null;
  private teamId: string | null = null;
  private botUserId: string | null = null;
  private botId: string | null = null;
  private readonly users = new Map<string, SlackUser | null>();
  private readonly linked = new Set<string>();
  private readonly accessCache = new Map<string, DocumentAccessInput>();
  private listed = new Map<string, SlackChannel>();
  private readonly skipped: string[] = [];
  private usersPrefetched = false;

  constructor(
    private readonly source: { id: string; workspaceId: string; config: unknown },
    private readonly token: string,
    private readonly client: SlackClient,
    private readonly ctx: ConnectorSyncContext,
    private readonly pending: PendingItem[],
    private readonly budget: SyncBudget
  ) {}

  private get sourceId() {
    return this.source.id;
  }

  private isOwn(m: SlackMessage): boolean {
    return isOwnBotMessage(m, { botId: this.botId, botUserId: this.botUserId, appId: process.env.SLACK_APP_ID || null });
  }

  /** A thread whose only replies are Noviant's (someone asked the bot about this message). */
  private botOnlyThread(m: SlackMessage): boolean {
    const users = m.reply_users;
    return isThreadRoot(m) && Array.isArray(users) && users.length > 0 && Boolean(this.botUserId) && users.every(u => u === this.botUserId);
  }

  /**
   * The messages Noviant should index: its own posts removed, and a root whose only replies were
   * Noviant's treated as a plain message (it stays in its day document; the bot answers do not).
   */
  private others(messages: SlackMessage[]): SlackMessage[] {
    return messages.filter(m => !this.isOwn(m)).map(m => (this.botOnlyThread(m) ? { ...m, reply_count: 0 } : m));
  }

  async run(): Promise<ConnectorSyncResult | void> {
    this.runStart = await runStartedAt(this.ctx.runId);
    this.cursor = await readCursor<SlackCursor>(this.sourceId);
    this.states = { ...(this.cursor.channels ?? {}) };

    const auth = await this.client.call<{ url?: string; team_id?: string; user_id?: string; bot_id?: string }>("auth.test");
    this.teamUrl = auth.url ?? null;
    this.teamId = auth.team_id ?? null;
    this.botUserId = auth.user_id ?? null;
    this.botId = auth.bot_id ?? null;
    await patchCursor(this.sourceId, { teamUrl: this.teamUrl, botUserId: this.botUserId, botId: this.botId });

    this.listed = new Map((await this.listChannels()).map(c => [c.id, c]));
    await this.dropUnlistedChannels();

    const overflow = this.pending.some(i => i.k === "overflow");
    const leftover = await this.processPending();

    const targetedOnly = this.ctx.trigger === "webhook" && this.pending.length > 0 && !overflow;
    if (!targetedOnly) await this.syncChannels();

    if (leftover.length > 0) await appendPending([this.sourceId], leftover);
    if (this.budget.stopped || leftover.length > 0) {
      const { enqueueFollowupSync } = await import("@/lib/jobs/register/slack-notion");
      await enqueueFollowupSync(this.source, followupTrigger(this.ctx.trigger), 5_000);
      const remaining = [...this.listed.keys()].filter(id => this.needsPass(id)).length;
      return {
        status: "partial",
        error: `Slack sync is still catching up${remaining ? ` (${remaining} conversation${remaining === 1 ? "" : "s"} left)` : ""}; it continues automatically.`,
      };
    }
    if (this.skipped.length > 0) {
      return { status: "partial", error: `Skipped ${this.skipped.length} conversation(s): ${this.skipped.slice(0, 5).join("; ")}` };
    }
  }

  // ── Channels ───────────────────────────────────────────────────────────────

  private conversationTypes(): string {
    const config = (this.source.config ?? {}) as { scope?: unknown };
    const scopes = typeof config.scope === "string" ? config.scope.split(",").map(s => s.trim()) : null;
    const types = ["public_channel"];
    if (!scopes || scopes.includes("groups:read")) types.push("private_channel");
    if (scopes?.includes("mpim:read")) types.push("mpim");
    if (scopes?.includes("im:read")) types.push("im");
    return types.join(",");
  }

  private async listChannels(): Promise<SlackChannel[]> {
    const all = await this.client.all<SlackChannel>("conversations.list", { types: this.conversationTypes(), exclude_archived: false }, "channels");
    return all.filter(c => c.is_im || c.is_member);
  }

  /** Documents of conversations the bot is no longer in (left, removed, deleted) and legacy-format ids. */
  private async dropUnlistedChannels() {
    const ids = await documentExternalIds(this.sourceId);
    const stale = ids.filter(id => {
      const parsed = parseSlackExternalId(id);
      return !parsed || !this.listed.has(parsed.channelId);
    });
    if (stale.length > 0) await deleteDocuments({ runId: this.ctx.runId, sourceId: this.sourceId, externalIds: stale });
    for (const id of Object.keys(this.states)) {
      if (!this.listed.has(id)) {
        delete this.states[id];
        await patchCursorEntry(this.sourceId, "channels", id, null);
      }
    }
  }

  private needsPass(channelId: string): boolean {
    const st = this.states[channelId] ?? {};
    const fullPass = this.cursor.fullPass?.startedAt;
    return !st.latestTs || Boolean(st.pass) || Boolean(fullPass && (!st.fullAt || st.fullAt < fullPass));
  }

  private async syncChannels() {
    const fullEvery = envNumber("SLACK_FULL_RESYNC_HOURS", 168) * HOUR;
    if (!this.cursor.fullPass && (!this.cursor.lastFullAt || this.runStart.getTime() - Date.parse(this.cursor.lastFullAt) > fullEvery)) {
      this.cursor.fullPass = { startedAt: this.runStart.toISOString() };
      await patchCursor(this.sourceId, { fullPass: this.cursor.fullPass });
    }

    const channels = [...this.listed.values()];
    const incremental = channels.filter(c => !this.needsPass(c.id));
    const passes = channels.filter(c => this.needsPass(c.id));

    for (const channel of incremental) {
      if (this.budget.exceeded()) break;
      await this.guard(channel, ctx => this.channelIncremental(ctx));
    }
    for (const channel of passes) {
      if (this.budget.exceeded()) break;
      await this.guard(channel, ctx => this.channelPass(ctx));
    }

    const fullPass = this.cursor.fullPass?.startedAt;
    if (fullPass && !this.budget.stopped && channels.every(c => !this.needsPass(c.id))) {
      this.cursor.lastFullAt = fullPass;
      this.cursor.fullPass = null;
      await patchCursor(this.sourceId, { lastFullAt: fullPass, fullPass: null });
    }
  }

  /** Run channel work; skip the channel on channel-level Slack errors, rethrow auth and transient ones. */
  private async guard(channel: SlackChannel, work: (ctx: ChannelCtx) => Promise<void>) {
    try {
      await work(await this.channelContext(channel));
    } catch (err) {
      if (err instanceof SlackAuthError || isTransientError(err)) throw err;
      if (err instanceof SlackApiError && CHANNEL_SKIP_CODES.has(err.code)) {
        this.skipped.push(`${channel.name ? `#${channel.name}` : channel.id} (${err.message})`);
        return;
      }
      throw err;
    }
  }

  private async saveState(channelId: string, state: SlackChannelState) {
    this.states[channelId] = state;
    await patchCursorEntry(this.sourceId, "channels", channelId, state);
  }

  private names(): NameLookup {
    return {
      user: id => {
        const u = this.users.get(id);
        return u ? u.profile?.display_name || u.profile?.real_name || u.real_name || u.name || undefined : undefined;
      },
      channel: id => this.listed.get(id)?.name,
    };
  }

  private async channelContext(channel: SlackChannel): Promise<ChannelCtx> {
    if (channel.is_im && channel.user) await this.ensureUsers([channel.user]);
    const names = this.names();
    return {
      channel,
      label: channelLabel(channel, names),
      teamId: this.teamId,
      teamUrl: this.teamUrl,
      names,
      access: await this.channelAccess(channel),
    };
  }

  /** CON-02: public channels follow the source; private channels, group DMs and DMs are member-only. */
  private async channelAccess(channel: SlackChannel, fresh = false): Promise<DocumentAccessInput> {
    if (!fresh) {
      const cached = this.accessCache.get(channel.id);
      if (cached) return cached;
    }
    let access: DocumentAccessInput;
    if (!channel.is_private && !channel.is_im && !channel.is_mpim) {
      access = { mode: "source" };
    } else {
      const members = channel.is_im
        ? channel.user ? [channel.user] : []
        : await this.client.all<string>("conversations.members", { channel: channel.id }, "members");
      await this.ensureUsers(members);
      const principals: AccessPrincipal[] = [];
      for (const id of members) {
        const user = this.users.get(id);
        if (id === this.botUserId || user?.is_bot) continue;
        principals.push({ type: "external_user", id, provider: "slack" });
        if (user?.profile?.email) principals.push({ type: "email", id: user.profile.email });
      }
      access = { mode: "restricted", principals };
    }
    this.accessCache.set(channel.id, access);
    return access;
  }

  // ── Users and identities ───────────────────────────────────────────────────

  /** Many unknown users at once (a big channel): one paginated users.list beats hundreds of users.info. */
  private async prefetchUsers() {
    this.usersPrefetched = true;
    try {
      for await (const page of this.client.pages<SlackUser>("users.list", {}, "members")) {
        for (const user of page) {
          this.users.set(user.id, user);
          await this.linkIdentity(user);
        }
      }
    } catch (err) {
      if (err instanceof SlackAuthError || isTransientError(err)) throw err;
      // Fall back to users.info one by one.
    }
  }

  private async ensureUsers(ids: string[]) {
    const unknown = [...new Set(ids)].filter(id => !this.users.has(id));
    if (unknown.length > 25 && !this.usersPrefetched) await this.prefetchUsers();
    for (const id of unknown) {
      if (this.users.has(id) || !/^[UW][A-Z0-9]+$/.test(id)) continue;
      try {
        const res = await this.client.call<{ user?: SlackUser }>("users.info", { user: id });
        this.users.set(id, res.user ?? null);
        if (res.user) await this.linkIdentity(res.user);
      } catch (err) {
        if (err instanceof SlackApiError && !(err instanceof SlackAuthError) && (err.code === "user_not_found" || err.code === "user_not_visible")) {
          this.users.set(id, null);
          continue;
        }
        if (err instanceof SlackApiError && err.code === "missing_scope") {
          this.users.set(id, null); // names fall back to ids
          continue;
        }
        throw err;
      }
    }
  }

  /** Link a Slack user to the Noviant member with the same email (never re-links someone else's identity). */
  private async linkIdentity(user: SlackUser) {
    const email = user.profile?.email;
    if (!email || user.is_bot || user.deleted || this.linked.has(user.id)) return;
    this.linked.add(user.id);
    const userId = await findWorkspaceUserIdByEmail(this.source.workspaceId, email);
    if (userId) await linkExternalIdentity({ userId, provider: "slack", externalId: user.id, email, verified: false });
  }

  // ── Documents ──────────────────────────────────────────────────────────────

  private async upsertBuilt(ctx: ChannelCtx, doc: NonNullable<ReturnType<typeof buildDayDocument>>) {
    await upsertDocument({
      runId: this.ctx.runId,
      sourceId: this.sourceId,
      externalId: doc.externalId,
      title: doc.title,
      url: doc.url,
      fileType: doc.fileType,
      content: "",
      chunks: doc.chunks,
      sourceUpdatedAt: doc.sourceUpdatedAt,
      metadata: doc.metadata,
      access: ctx.access,
    });
  }

  private async remove(externalIds: string[]) {
    if (externalIds.length > 0) await deleteDocuments({ runId: this.ctx.runId, sourceId: this.sourceId, externalIds });
  }

  /** Write (or, when it has no messages left, delete) one channel-day document. */
  private async writeDay(ctx: ChannelCtx, day: string, all: SlackMessage[]) {
    const messages = this.others(all);
    await this.ensureUsers(referencedUserIds(messages));
    const doc = buildDayDocument(day, messages, ctx);
    if (!doc) return this.remove([slackDayId(ctx.channel.id, day)]);
    await this.upsertBuilt(ctx, doc);
    await this.indexFiles(ctx, messages.filter(m => !isReply(m) && !isThreadRoot(m)));
  }

  /** Re-read a thread and write it; a thread without replies (or gone) is deleted. */
  private async refreshThread(ctx: ChannelCtx, rootTs: string): Promise<SlackMessage[]> {
    let messages: SlackMessage[];
    try {
      messages = await this.client.all<SlackMessage>("conversations.replies", { channel: ctx.channel.id, ts: rootTs }, "messages");
    } catch (err) {
      if (err instanceof SlackApiError && (err.code === "thread_not_found" || err.code === "message_not_found")) messages = [];
      else throw err;
    }
    // Noviant's own replies (bot answers) are dropped; a thread with only those left is not indexed.
    messages = this.others(messages);
    const replies = messages.filter(m => isReply(m));
    await this.ensureUsers(referencedUserIds(messages));
    const doc = replies.length > 0 ? buildThreadDocument(messages, ctx) : null;
    if (!doc) {
      await this.remove([slackThreadId(ctx.channel.id, rootTs)]);
      return messages;
    }
    await this.upsertBuilt(ctx, doc);
    await this.indexFiles(ctx, messages);
    return messages;
  }

  /** Re-read one UTC day of top-level history and rewrite its document. */
  private async rebuildDay(ctx: ChannelCtx, day: string) {
    const messages = await this.client.all<SlackMessage>(
      "conversations.history",
      { channel: ctx.channel.id, oldest: dayStartTs(day), latest: dayEndTs(day), inclusive: true },
      "messages"
    );
    await this.writeDay(ctx, day, messages.filter(m => dayOf(m.ts) === day));
  }

  /** CON-16: text files, snippets, PDFs and DOCX shared in messages become their own documents. */
  private async indexFiles(ctx: ChannelCtx, messages: SlackMessage[]) {
    for (const m of messages) {
      if (!hasContent(m) || this.isOwn(m)) continue;
      for (const f of m.files ?? []) {
        if (!f.id || f.mode === "tombstone" || f.mode === "external" || f.is_external || f.file_access === "check_file_info") continue;
        const kind = fileKindOf({ mimeType: f.mimetype, name: f.name, filetype: f.filetype });
        if (!kind || (f.size ?? 0) > maxFileBytes()) continue;
        const externalId = slackFileDocId(ctx.channel.id, f.id);
        let title = f.title || f.name || f.id;
        let content: string;
        const reuse = await reusableDocument(this.sourceId, externalId);
        if (reuse) {
          title = reuse.title;
          content = reuse.content;
        } else {
          const url = f.url_private_download ?? f.url_private;
          if (!url) continue;
          try {
            const { buffer } = await downloadWithLimit(url, {
              headers: { Authorization: `Bearer ${this.token}` },
              allowedHosts: SLACK_FILE_HOSTS,
            });
            content = await extractFileText(buffer, kind);
          } catch (err) {
            if (isTransientError(err)) throw err;
            console.warn(`[Slack] Skipped file ${f.id}: ${errorMessage(err)}`);
            continue;
          }
          if (!content.trim()) continue;
        }
        await upsertDocument({
          runId: this.ctx.runId,
          sourceId: this.sourceId,
          externalId,
          title,
          url: f.permalink ?? null,
          fileType: documentFileType(kind),
          content,
          sourceUpdatedAt: tsToDate(m.ts),
          metadata: {
            provider: "slack",
            scopes: [{ type: "channel", id: ctx.channel.id, name: ctx.label }],
            kind: "file",
            channelId: ctx.channel.id,
            channelName: ctx.label,
            fileId: f.id,
            fileName: f.name ?? null,
            messageTs: m.ts,
            ...(m.thread_ts ? { threadTs: m.thread_ts } : {}),
            ...(this.teamId ? { teamId: this.teamId } : {}),
          },
          access: ctx.access,
        });
      }
    }
  }

  // ── Channel pass (full) ────────────────────────────────────────────────────

  private async channelPass(ctx: ChannelCtx) {
    const id = ctx.channel.id;
    const prior = this.states[id] ?? {};
    const pass = prior.pass ?? { startedAt: this.runStart.toISOString() };
    let newest = pass.maxTs;
    let openDay: string | null = null;
    let bucket: SlackMessage[] = [];

    const flush = async () => {
      if (openDay && bucket.length > 0) await this.writeDay(ctx, openDay, bucket);
      else if (openDay) await this.remove([slackDayId(id, openDay)]);
      bucket = [];
    };

    for await (const page of this.client.pages<SlackMessage>("conversations.history", { channel: id, latest: pass.before }, "messages")) {
      for (const m of page) {
        newest = maxTs(newest, activityTs(m));
        if (isReply(m)) continue; // broadcast copies of replies live in their thread
        const day = dayOf(m.ts);
        if (openDay !== day) {
          await flush();
          openDay = day;
        }
        if (isThreadRoot(m)) {
          await this.refreshThread(ctx, m.ts);
          if (this.botOnlyThread(m) && hasContent(m)) bucket.push(m);
        } else if (hasContent(m) && !this.isOwn(m)) bucket.push(m);
      }
      if (this.budget.exceeded() && openDay) {
        // Resume by re-reading the open day in full (latest is exclusive).
        const nextDay = new Date(Date.parse(`${openDay}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
        await this.saveState(id, { ...prior, pass: { ...pass, before: dayStartTs(nextDay), maxTs: newest } });
        return;
      }
    }
    await flush();

    // Sweep: the channel's documents this pass did not touch were deleted in Slack.
    const stale = await documentExternalIds(this.sourceId, { prefix: slackChannelPrefix(id), seenBefore: new Date(pass.startedAt) });
    await this.remove(stale);
    await this.saveState(id, { latestTs: maxTs(prior.latestTs, newest) ?? prior.latestTs, fullAt: pass.startedAt });
  }

  // ── Incremental ────────────────────────────────────────────────────────────

  private async channelIncremental(ctx: ChannelCtx) {
    const id = ctx.channel.id;
    const prior = this.states[id] ?? {};
    const since = prior.latestTs;
    if (!since) return this.channelPass(ctx);
    const lookbackDays = envNumber("SLACK_THREAD_LOOKBACK_DAYS", 7);
    let newest: string | undefined = since;
    let openDay: string | null = null;
    let bucket: SlackMessage[] = [];
    let touched = false;

    const flush = async () => {
      if (openDay && touched) await this.writeDay(ctx, openDay, bucket);
      bucket = [];
      touched = false;
    };

    for await (const page of this.client.pages<SlackMessage>(
      "conversations.history",
      { channel: id, oldest: lookbackTs(since, lookbackDays), inclusive: true },
      "messages"
    )) {
      for (const m of page) {
        newest = maxTs(newest, activityTs(m));
        if (isReply(m)) continue;
        const day = dayOf(m.ts);
        if (openDay !== day) {
          await flush();
          openDay = day;
        }
        const isNew = cmpTs(activityTs(m), since) > 0;
        if (isNew) touched = true;
        if (isThreadRoot(m)) {
          if (isNew) await this.refreshThread(ctx, m.ts);
          if (this.botOnlyThread(m) && hasContent(m)) bucket.push(m);
        } else if (hasContent(m) && !this.isOwn(m)) {
          bucket.push(m);
        }
      }
    }
    await flush();
    await this.saveState(id, { ...prior, latestTs: newest });
  }

  // ── Targeted work from events ──────────────────────────────────────────────

  /** Process the pending inbox. Returns items left for a follow-up run (time budget). */
  private async processPending(): Promise<PendingItem[]> {
    const threads = new Map<string, Set<string>>();
    const days = new Map<string, Set<string>>();
    const acl = new Set<string>();
    const backfill = new Set<string>();
    const add = (map: Map<string, Set<string>>, c: string, v: string) => map.set(c, (map.get(c) ?? new Set()).add(v));

    for (const item of this.pending) {
      const c = typeof item.c === "string" ? item.c : "";
      switch (item.k) {
        case "thread":
          if (c && typeof item.ts === "string") add(threads, c, item.ts);
          break;
        case "day":
          if (c && typeof item.v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.v)) add(days, c, item.v);
          break;
        case "acl":
          if (c) acl.add(c);
          break;
        case "channel":
          if (c) backfill.add(c);
          break;
        case "member_joined":
          if (c) (item.u && item.u === this.botUserId ? backfill : acl).add(c);
          break;
        case "channel_deleted":
          if (c) {
            const ids = await documentExternalIds(this.sourceId, { prefix: slackChannelPrefix(c) });
            await this.remove(ids);
            if (!this.listed.has(c) && this.states[c]) {
              delete this.states[c];
              await patchCursorEntry(this.sourceId, "channels", c, null);
            }
          }
          break;
        case "file_deleted":
          if (typeof item.id === "string" && /^F[A-Z0-9]+$/.test(item.id)) {
            await this.remove(await documentExternalIds(this.sourceId, { prefix: "slack:", suffix: `:file:${item.id}` }));
          }
          break;
        default:
          break;
      }
    }

    const leftover: PendingItem[] = [];
    const channels = new Set([...threads.keys(), ...days.keys(), ...acl, ...backfill]);
    for (const c of channels) {
      const channel = this.listed.get(c);
      if (!channel) continue; // not a member (anymore): nothing to read
      if (this.budget.exceeded()) {
        for (const ts of threads.get(c) ?? []) leftover.push({ k: "thread", c, ts });
        for (const v of days.get(c) ?? []) leftover.push({ k: "day", c, v });
        if (acl.has(c)) leftover.push({ k: "acl", c });
        if (backfill.has(c)) leftover.push({ k: "channel", c });
        continue;
      }
      await this.guard(channel, async ctx => {
        if (acl.has(c)) await this.refreshAccess(channel);
        const fresh = acl.has(c) ? { ...ctx, access: await this.channelAccess(channel) } : ctx;
        if (backfill.has(c) && !this.states[c]?.latestTs) {
          await this.channelPass(fresh);
          return;
        }
        const dayList = new Set(days.get(c) ?? []);
        for (const ts of threads.get(c) ?? []) {
          await this.refreshThread(fresh, ts);
          dayList.add(dayOf(ts)); // the root may have joined or left the day document
        }
        for (const day of dayList) await this.rebuildDay(fresh, day);
      });
    }
    return leftover;
  }

  /** A private conversation's members changed: re-apply access to all its documents. */
  private async refreshAccess(channel: SlackChannel) {
    const access = await this.channelAccess(channel, true);
    const ids = await documentIdsFor(this.sourceId, slackChannelPrefix(channel.id));
    for (const documentId of ids) await applyDocumentAccess(prisma, documentId, access);
  }
}

function followupTrigger(trigger: SyncTrigger): SyncTrigger {
  return trigger === "webhook" ? "webhook" : "schedule";
}
