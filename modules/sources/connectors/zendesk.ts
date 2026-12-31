/**
 * Zendesk connector (CON-19): tickets with their comments, and Help Center articles.
 *
 * Sync model (Source.syncCursor, see ZendeskCursor):
 *  - Tickets: the cursor-based incremental export (/api/v2/incremental/tickets/cursor). The first run
 *    starts SUPPORT_BACKFILL_DAYS back (default 365); later runs continue from the stored
 *    `after_cursor`, saved after every page so a run that hits its time budget resumes where it
 *    stopped. Deleted tickets come through the export with status "deleted" and are removed.
 *    Comments come from /api/v2/tickets/{id}/comments (all pages, with users sideloaded).
 *  - Articles: /api/v2/help_center/incremental/articles from the last end_time; a daily reconcile
 *    lists every article and removes the ones that are gone (deleted or archived).
 *  - Webhooks (app/api/webhooks/zendesk) queue a hinted sync for the ticket/article that changed.
 *
 * Access (CON-02), mirroring who can see it in Zendesk:
 *  - public comments → one document per ticket, `source` (every agent can see tickets);
 *  - internal notes → a separate "<ticket> (internal notes)" document, `restricted` to the account's
 *    agents and admins (email + Zendesk user id), so it can never leak to people who are not agents;
 *  - articles → `source` when visible to everyone or to signed-in users; `restricted` to agents when
 *    the article is a draft or every user segment it has is staff-only.
 */
import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/retry";
import { scopeMetadata } from "@/lib/document-scope";
import type { ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { upsertDocument, deleteDocuments, applyDocumentAccess, type AccessPrincipal, type ChunkInput, type DocumentAccessInput } from "@/modules/sources/pipeline";
import { zendeskClientForSource, ZENDESK_PROVIDER, type ZendeskClient, type ZendeskDeps } from "./zendesk-client";
import { ensureZendeskWebhooks, readZendeskHint, readZendeskWebhookState } from "./zendesk-webhooks";
import {
  OutOfTime,
  accessFingerprint,
  backfillDays,
  budgetMs,
  continueLater,
  deadline,
  formatStamp,
  htmlToText,
  isFresh,
  loadExisting,
  messageChunks,
  recordExternalIdentity,
  type ExistingDoc,
} from "./zendesk-intercom-common";

const RECONCILE_EVERY_MS = 24 * 3600_000;

export const zendeskTicketId = (id: number | string) => `zendesk-ticket-${id}`;
export const zendeskInternalNotesId = (id: number | string) => `zendesk-ticket-${id}-internal`;
export const zendeskArticleId = (id: number | string) => `zendesk-article-${id}`;

export interface ZendeskCursor {
  version: 1;
  tickets?: { cursor?: string | null; startTime?: number };
  articles?: { since?: number; next?: string | null; enabled?: boolean };
  articlesReconciledAt?: string;
  /** Fingerprint of the agent list last applied to restricted documents. */
  agentsKey?: string;
}

export function readZendeskCursor(value: unknown): ZendeskCursor {
  const v = value as Partial<ZendeskCursor> | null;
  return v && v.version === 1 ? ({ ...v } as ZendeskCursor) : { version: 1 };
}

export interface ZendeskSyncDeps extends ZendeskDeps {
  budgetMs?: number;
  continueLater?: (source: { id: string; workspaceId: string }) => Promise<void>;
}

// ── API shapes ───────────────────────────────────────────────────────────────

export interface ZendeskUser {
  id: number;
  name?: string | null;
  email?: string | null;
  role?: string | null;
  active?: boolean;
  suspended?: boolean;
}
export interface ZendeskTicket {
  id: number;
  subject?: string | null;
  status?: string | null;
  priority?: string | null;
  type?: string | null;
  tags?: string[] | null;
  requester_id?: number | null;
  assignee_id?: number | null;
  group_id?: number | null;
  organization_id?: number | null;
  created_at?: string | null;
  updated_at: string;
}
export interface ZendeskComment {
  id: number;
  author_id?: number | null;
  body?: string | null;
  plain_body?: string | null;
  html_body?: string | null;
  public?: boolean;
  created_at?: string | null;
  attachments?: Array<{ file_name?: string | null }> | null;
}
export interface ZendeskArticle {
  id: number;
  title?: string | null;
  body?: string | null;
  html_url?: string | null;
  draft?: boolean;
  locale?: string | null;
  section_id?: number | null;
  user_segment_id?: number | null;
  user_segment_ids?: number[] | null;
  author_id?: number | null;
  updated_at: string;
  edited_at?: string | null;
}

type CursorPage<K extends string, T> = { [key in K]?: T[] } & { meta?: { has_more?: boolean }; links?: { next?: string | null } };

async function allCursorPages<K extends string, T>(client: ZendeskClient, firstUrl: string, key: K, checkTime?: () => void): Promise<T[]> {
  const out: T[] = [];
  let url: string | null = firstUrl;
  while (url) {
    checkTime?.();
    const page: CursorPage<K, T> = await client.get<CursorPage<K, T>>(url);
    out.push(...((page[key] as T[] | undefined) ?? []));
    url = page.meta?.has_more && page.links?.next ? page.links.next : null;
  }
  return out;
}

// ── Text ─────────────────────────────────────────────────────────────────────

const cap = (s: string | null | undefined) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");

function userLabel(users: Map<number, ZendeskUser>, id: number | null | undefined): string {
  if (!id) return "Unknown";
  const u = users.get(id);
  if (!u) return `User ${id}`;
  return u.email ? `${u.name ?? u.email} <${u.email}>` : u.name ?? `User ${id}`;
}

function roleLabel(users: Map<number, ZendeskUser>, id: number | null | undefined): string {
  const role = id ? users.get(id)?.role : null;
  return role === "end-user" ? "customer" : role === "admin" || role === "agent" ? "agent" : "user";
}

export function zendeskTicketHeader(ticket: ZendeskTicket, users: Map<number, ZendeskUser>): string {
  return [
    `Zendesk ticket #${ticket.id}: ${ticket.subject?.trim() || "(no subject)"}`,
    [
      `Status: ${cap(ticket.status) || "Unknown"}`,
      ticket.priority ? `Priority: ${cap(ticket.priority)}` : null,
      ticket.type ? `Type: ${cap(ticket.type)}` : null,
    ]
      .filter(Boolean)
      .join(" · "),
    `Requester: ${userLabel(users, ticket.requester_id)}`,
    `Assignee: ${ticket.assignee_id ? userLabel(users, ticket.assignee_id) : "Unassigned"}`,
    ticket.tags?.length ? `Tags: ${ticket.tags.join(", ")}` : null,
    `Created: ${formatStamp(ticket.created_at ? new Date(ticket.created_at) : null)} · Updated: ${formatStamp(new Date(ticket.updated_at))}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function commentBody(c: ZendeskComment): string {
  const text = c.plain_body?.trim() || c.body?.trim() || htmlToText(c.html_body);
  const files = (c.attachments ?? []).map(a => a.file_name).filter(Boolean);
  return [text, files.length ? `[Attachments: ${files.join(", ")}]` : null].filter(Boolean).join("\n");
}

/** Chunks for the public conversation and for internal notes of one ticket. */
export function zendeskTicketChunks(ticket: ZendeskTicket, comments: ZendeskComment[], users: Map<number, ZendeskUser>): { publicChunks: ChunkInput[]; internalChunks: ChunkInput[] } {
  const subject = ticket.subject?.trim() || "(no subject)";
  const updated = new Date(ticket.updated_at);
  const header = zendeskTicketHeader(ticket, users);
  const publicChunks: ChunkInput[] = [{ content: header, sourceUpdatedAt: updated, metadata: { kind: "ticket_header" } }];
  const internal: ChunkInput[] = [];
  const sorted = [...comments].sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? "") || a.id - b.id);
  for (const c of sorted) {
    const body = commentBody(c);
    if (!body) continue;
    const at = c.created_at ? new Date(c.created_at) : null;
    const who = `${users.get(c.author_id ?? 0)?.name ?? (c.author_id ? `User ${c.author_id}` : "Unknown")} (${roleLabel(users, c.author_id)})`;
    const isPublic = c.public !== false;
    const prefix = `Ticket #${ticket.id} "${subject}" · ${formatStamp(at)} · ${who} ${isPublic ? "replied" : "added an internal note"}:`;
    (isPublic ? publicChunks : internal).push(...messageChunks({ prefix, body, at, metadata: { commentId: c.id, public: isPublic } }));
  }
  const internalChunks = internal.length
    ? [{ content: `Internal notes on Zendesk ticket #${ticket.id}: ${subject} (visible to Zendesk agents only)`, sourceUpdatedAt: updated, metadata: { kind: "ticket_header" } }, ...internal]
    : [];
  return { publicChunks, internalChunks };
}

// ── Access ───────────────────────────────────────────────────────────────────

/** Agents and admins of the account: who may read internal notes and staff-only articles. */
export function agentAccess(agents: ZendeskUser[], me: ZendeskUser | null): DocumentAccessInput {
  const principals: AccessPrincipal[] = [];
  const seen = new Set<number>();
  for (const a of [...agents, ...(me ? [me] : [])]) {
    if (seen.has(a.id) || a.active === false || a.suspended) continue;
    if (a.role !== "agent" && a.role !== "admin" && a !== me) continue;
    seen.add(a.id);
    principals.push({ type: "external_user", provider: ZENDESK_PROVIDER, id: String(a.id) });
    if (a.email) principals.push({ type: "email", id: a.email.toLowerCase() });
  }
  return { mode: "restricted", principals };
}

export function articleAccess(article: ZendeskArticle, segments: Map<number, string>, agents: DocumentAccessInput): DocumentAccessInput {
  if (article.draft) return agents;
  const ids = article.user_segment_ids?.length ? article.user_segment_ids : article.user_segment_id ? [article.user_segment_id] : [];
  if (ids.length === 0) return { mode: "source" };
  // Unknown segments are treated as staff-only: the safe direction.
  return ids.every(id => (segments.get(id) ?? "staff") === "staff") ? agents : { mode: "source" };
}

// ── Sync ─────────────────────────────────────────────────────────────────────

export async function syncZendesk(sourceId: string, ctx: ConnectorSyncContext): Promise<ConnectorSyncResult | void> {
  return runZendeskSync(sourceId, ctx);
}

export async function runZendeskSync(sourceId: string, ctx: ConnectorSyncContext, deps: ZendeskSyncDeps = {}): Promise<ConnectorSyncResult | void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, userId: true, config: true, syncCursor: true },
  });
  if (!source) return;
  const { runId } = ctx;
  const client = await zendeskClientForSource(source.id, deps);
  const checkTime = deadline(budgetMs(deps.budgetMs), deps.now);
  const cursor = readZendeskCursor(source.syncCursor);
  const hint = readZendeskHint(ctx.hint);
  const now = (deps.now ?? Date.now)();
  const saveCursor = () => prisma.source.updateMany({ where: { id: source.id }, data: { syncCursor: cursor as object } });
  let config = { ...((source.config ?? {}) as Record<string, unknown>) };
  const saveConfig = async (patch: Record<string, unknown>) => {
    config = { ...config, ...patch };
    await prisma.source.updateMany({ where: { id: source.id }, data: { config: config as object } });
  };

  // Who connected (ExternalIdentity), and the account's agents (internal-note access).
  const me = (await client.get<{ user: ZendeskUser }>("/api/v2/users/me.json")).user;
  await recordExternalIdentity(source.userId, ZENDESK_PROVIDER, me.id, me.email);
  if (config.zendeskUserId !== me.id) await saveConfig({ zendeskUserId: me.id, zendeskUserEmail: me.email ?? null, zendeskUserRole: me.role ?? null });

  let agents: ZendeskUser[] = [];
  try {
    agents = await allCursorPages<"users", ZendeskUser>(client, "/api/v2/users.json?role[]=agent&role[]=admin&page[size]=100", "users");
  } catch (err) {
    // Only admins can list users in some accounts: then only the connecting agent keeps internal notes.
    if (!(err instanceof HttpError) || err.status !== 403) throw err;
  }
  const agentsOnly = agentAccess(agents, me);
  const agentsKey = accessFingerprint(agentsOnly);
  if (cursor.agentsKey && cursor.agentsKey !== agentsKey) {
    const restricted = await prisma.document.findMany({ where: { sourceId: source.id, aclMode: "restricted" }, select: { id: true } });
    for (const d of restricted) await applyDocumentAccess(prisma, d.id, agentsOnly);
  }
  cursor.agentsKey = agentsKey;
  await saveCursor();

  // Live updates: Noviant's webhooks + trigger in the account (admins only; retried weekly otherwise).
  if (ctx.trigger !== "webhook") {
    const state = await ensureZendeskWebhooks(client, source.id, readZendeskWebhookState(config), now);
    if (state) await saveConfig({ webhook: state });
  }

  const existing = await loadExisting(source.id);
  const remove = async (externalIds: string[]) => {
    const present = externalIds.filter(id => existing.has(id));
    if (present.length === 0) return;
    await deleteDocuments({ runId, sourceId: source.id, externalIds: present });
    for (const id of present) existing.delete(id);
  };

  const users = new Map<number, ZendeskUser>();
  for (const u of [...agents, me]) users.set(u.id, u);
  const addUsers = (list: ZendeskUser[] | undefined) => list?.forEach(u => users.set(u.id, u));

  const writeTicket = async (ticket: ZendeskTicket, force: boolean) => {
    const publicId = zendeskTicketId(ticket.id);
    const internalId = zendeskInternalNotesId(ticket.id);
    if (ticket.status === "deleted") return remove([publicId, internalId]);
    const updated = new Date(ticket.updated_at);
    if (!force && isFresh(existing, publicId, updated)) return;
    const comments = await allCursorPages<"comments", ZendeskComment>(client, `/api/v2/tickets/${ticket.id}/comments.json?include=users&page[size]=100`, "comments").catch(async err => {
      if (err instanceof HttpError && err.status === 404) return null;
      throw err;
    });
    if (comments === null) return remove([publicId, internalId]);
    // Comment authors (sideloaded users come with each page; fetch any still unknown in one call).
    const unknown = [...new Set([ticket.requester_id, ticket.assignee_id, ...comments.map(c => c.author_id)])].filter((id): id is number => !!id && !users.has(id));
    if (unknown.length) {
      const many = await client.get<{ users?: ZendeskUser[] }>(`/api/v2/users/show_many.json?ids=${unknown.slice(0, 100).join(",")}`).catch(() => ({ users: [] }));
      addUsers(many.users);
    }
    const { publicChunks, internalChunks } = zendeskTicketChunks(ticket, comments, users);
    const subject = ticket.subject?.trim() || "(no subject)";
    const url = `${client.base}/agent/tickets/${ticket.id}`;
    const metadata = { ...scopeMetadata(ZENDESK_PROVIDER, []), ticketId: ticket.id, status: ticket.status ?? null };
    await upsertDocument({
      runId,
      sourceId: source.id,
      externalId: publicId,
      title: `#${ticket.id} ${subject}`,
      url,
      fileType: "zendesk_ticket",
      content: "",
      chunks: publicChunks,
      sourceUpdatedAt: updated,
      access: { mode: "source" },
      metadata,
    });
    existing.set(publicId, { id: "", sourceUpdatedAt: updated, indexStatus: "indexed", fileType: "zendesk_ticket" });
    if (internalChunks.length) {
      await upsertDocument({
        runId,
        sourceId: source.id,
        externalId: internalId,
        title: `#${ticket.id} ${subject} (internal notes)`,
        url,
        fileType: "zendesk_internal_notes",
        content: "",
        chunks: internalChunks,
        sourceUpdatedAt: updated,
        access: agentsOnly,
        metadata: { ...metadata, internal: true },
      });
    } else {
      await remove([internalId]);
    }
  };

  let segments: Map<number, string> | null = null;
  const loadSegments = async () => {
    if (segments) return segments;
    segments = new Map();
    try {
      const list = await allCursorPages<"user_segments", { id: number; user_type?: string }>(client, "/api/v2/help_center/user_segments.json?page[size]=100", "user_segments");
      for (const s of list) segments.set(s.id, s.user_type === "staff" ? "staff" : "signed_in_users");
    } catch (err) {
      if (!(err instanceof HttpError) || (err.status !== 403 && err.status !== 404)) throw err;
    }
    return segments;
  };

  const writeArticle = async (article: ZendeskArticle, force: boolean) => {
    const externalId = zendeskArticleId(article.id);
    const updated = new Date(article.updated_at);
    if (!force && isFresh(existing, externalId, updated)) return;
    const title = article.title?.trim() || `Article ${article.id}`;
    const body = htmlToText(article.body);
    await upsertDocument({
      runId,
      sourceId: source.id,
      externalId,
      title,
      url: article.html_url ?? null,
      fileType: "zendesk_article",
      content: [`Help Center article: ${title}${article.draft ? " (draft)" : ""}`, "", body || "No article text."].join("\n"),
      sourceUpdatedAt: updated,
      access: articleAccess(article, await loadSegments(), agentsOnly),
      metadata: { ...scopeMetadata(ZENDESK_PROVIDER, []), articleId: article.id, locale: article.locale ?? null, draft: Boolean(article.draft) },
    });
    existing.set(externalId, { id: "", sourceUpdatedAt: updated, indexStatus: "indexed", fileType: "zendesk_article" });
  };

  const notFound = (err: unknown) => err instanceof HttpError && err.status === 404;

  let paused = false;
  try {
    // Hinted items (webhooks) first, fetched even if they look current.
    for (const id of new Set(hint?.ticketIds ?? [])) {
      checkTime();
      try {
        const data = await client.get<{ ticket: ZendeskTicket }>(`/api/v2/tickets/${id}.json`);
        await writeTicket(data.ticket, true);
      } catch (err) {
        if (!notFound(err)) throw err;
        await remove([zendeskTicketId(id), zendeskInternalNotesId(id)]);
      }
    }
    for (const id of new Set(hint?.articleIds ?? [])) {
      checkTime();
      try {
        const data = await client.get<{ article: ZendeskArticle }>(`/api/v2/help_center/articles/${id}.json`);
        await writeArticle(data.article, true);
      } catch (err) {
        if (!notFound(err)) throw err;
        await remove([zendeskArticleId(id)]);
      }
    }

    // ── Tickets: cursor-based incremental export ──
    const tickets = (cursor.tickets ??= {});
    tickets.startTime ??= Math.floor(now / 1000) - backfillDays() * 86400;
    for (;;) {
      checkTime();
      const url = tickets.cursor
        ? `/api/v2/incremental/tickets/cursor.json?cursor=${encodeURIComponent(tickets.cursor)}&include=users`
        : `/api/v2/incremental/tickets/cursor.json?start_time=${tickets.startTime}&include=users`;
      const page = await client.get<{ tickets?: ZendeskTicket[]; users?: ZendeskUser[]; after_cursor?: string | null; end_of_stream?: boolean }>(url);
      addUsers(page.users);
      for (const t of page.tickets ?? []) {
        checkTime();
        await writeTicket(t, false);
      }
      if (page.after_cursor) tickets.cursor = page.after_cursor;
      await saveCursor();
      if (page.end_of_stream !== false || !page.after_cursor) break;
    }

    // ── Help Center articles ──
    const articles = (cursor.articles ??= {});
    if (articles.enabled !== false) {
      try {
        let url: string | null = articles.next ?? `/api/v2/help_center/incremental/articles.json?start_time=${articles.since ?? 0}`;
        while (url) {
          checkTime();
          const page: { articles?: ZendeskArticle[]; next_page?: string | null; end_time?: number } = await client.get(url);
          for (const a of page.articles ?? []) {
            checkTime();
            await writeArticle(a, false);
          }
          if (page.end_time) articles.since = page.end_time;
          url = page.next_page && (page.articles?.length ?? 0) > 0 ? page.next_page : null;
          articles.next = url;
          await saveCursor();
        }
      } catch (err) {
        if (!notFound(err) && !(err instanceof HttpError && err.status === 403)) throw err;
        // No Help Center in this account (or no access to it).
        articles.enabled = false;
        articles.next = null;
        await saveCursor();
      }
    }

    // ── Daily reconcile: articles that were deleted or archived ──
    const reconcileDue =
      articles.enabled !== false &&
      ctx.trigger !== "webhook" &&
      (ctx.trigger === "manual" || !cursor.articlesReconciledAt || now - Date.parse(cursor.articlesReconciledAt) > RECONCILE_EVERY_MS);
    if (reconcileDue) {
      const live = await allCursorPages<"articles", { id: number }>(client, "/api/v2/help_center/articles.json?page[size]=100", "articles", checkTime);
      const liveIds = new Set(live.map(a => zendeskArticleId(a.id)));
      // The list can leave out drafts the token may not list, so confirm each one is really gone.
      for (const externalId of [...existing.keys()].filter(id => id.startsWith("zendesk-article-") && !liveIds.has(id))) {
        checkTime();
        try {
          await client.get(`/api/v2/help_center/articles/${externalId.slice("zendesk-article-".length)}.json`);
        } catch (err) {
          if (!notFound(err)) throw err;
          await remove([externalId]);
        }
      }
      cursor.articlesReconciledAt = new Date(now).toISOString();
      await saveCursor();
    }
  } catch (err) {
    await saveCursor().catch(() => undefined);
    if (!(err instanceof OutOfTime)) throw err;
    paused = true;
  }

  if (paused) {
    await (deps.continueLater ?? continueLater)(source).catch(err =>
      console.error("[Zendesk] Could not queue the continuation:", err instanceof Error ? err.message : err)
    );
    return { status: "partial", error: "Still indexing Zendesk: this run stopped at its time limit and the sync continues automatically." };
  }
  return { status: "succeeded" };
}

export type { ExistingDoc };
