/**
 * Intercom connector (CON-19): conversations (each message part its own chunk with its own time),
 * a summary per company, and Help Center articles.
 *
 * Sync model (Source.syncCursor, see IntercomCursor):
 *  - Conversations: POST /conversations/search with `updated_at > since`, paged with `starting_after`.
 *    The first run starts SUPPORT_BACKFILL_DAYS back (default 365). The page cursor is saved as the
 *    pass goes, so a run that hits its time budget resumes; when a pass ends, `since` moves to the
 *    newest updated_at it saw. Unchanged conversations (same updated_at) are skipped; changed ones are
 *    read in full (GET /conversations/{id}, plain-text bodies).
 *  - Deletions: `conversation.deleted` webhooks remove at once; a daily reconcile looks the stored
 *    conversation ids up in batches (search `id IN [...]`) and removes the ones that are gone.
 *    Articles and companies are listed in full (companies once a day) and unseen ones removed.
 *  - Webhooks (app/api/webhooks/intercom) queue a hinted sync for the conversation that changed.
 *
 * Access (CON-02): customer-visible messages (the conversation's replies) → `source`; internal notes
 * (part_type "note", only teammates see them in Intercom) → a separate "(internal notes)" document
 * `restricted` to the workspace's teammates (Intercom admin id + email); draft articles likewise.
 * Company summaries and published articles → `source`.
 */
import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/retry";
import { scopeMetadata } from "@/lib/document-scope";
import type { ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { upsertDocument, deleteDocuments, applyDocumentAccess, type AccessPrincipal, type ChunkInput, type DocumentAccessInput } from "@/modules/sources/pipeline";
import { intercomClientForSource, INTERCOM_PROVIDER, type IntercomAdmin, type IntercomClient, type IntercomDeps } from "./intercom-client";
import { readIntercomHint } from "./intercom-webhooks";
import {
  OutOfTime,
  accessFingerprint,
  backfillDays,
  budgetMs,
  continueLater,
  deadline,
  formatStamp,
  fromUnix,
  htmlToText,
  isFresh,
  loadExisting,
  messageChunks,
  recordExternalIdentity,
} from "./zendesk-intercom-common";

const RECONCILE_EVERY_MS = 24 * 3600_000;
const COMPANIES_EVERY_MS = 24 * 3600_000;
const SEARCH_PAGE = 50;

export const intercomConversationId = (id: string) => `intercom-conversation-${id}`;
export const intercomNotesId = (id: string) => `intercom-conversation-${id}-notes`;
export const intercomArticleId = (id: string | number) => `intercom-article-${id}`;
export const intercomCompanyId = (id: string) => `intercom-company-${id}`;

export interface IntercomCursor {
  version: 1;
  conversations?: { since?: number; running?: { startingAfter?: string | null; max?: number } };
  companies?: { syncedAt?: string; nextPage?: number | null };
  reconciledAt?: string;
  teammatesKey?: string;
}

export function readIntercomCursor(value: unknown): IntercomCursor {
  const v = value as Partial<IntercomCursor> | null;
  return v && v.version === 1 ? ({ ...v } as IntercomCursor) : { version: 1 };
}

export interface IntercomSyncDeps extends IntercomDeps {
  budgetMs?: number;
  continueLater?: (source: { id: string; workspaceId: string }) => Promise<void>;
}

// ── API shapes ───────────────────────────────────────────────────────────────

interface Author {
  type?: string | null;
  id?: string | number | null;
  name?: string | null;
  email?: string | null;
}
export interface IntercomPart {
  id: string;
  part_type?: string | null;
  body?: string | null;
  created_at?: number | null;
  author?: Author | null;
  redacted?: boolean;
  attachments?: Array<{ name?: string | null }> | null;
}
export interface IntercomConversation {
  id: string;
  title?: string | null;
  created_at?: number | null;
  updated_at: number;
  state?: string | null;
  priority?: string | null;
  admin_assignee_id?: string | number | null;
  source?: { id?: string; subject?: string | null; body?: string | null; author?: Author | null; url?: string | null; attachments?: Array<{ name?: string | null }> | null } | null;
  conversation_parts?: { conversation_parts?: IntercomPart[] | null } | null;
  tags?: { tags?: Array<{ name?: string | null }> | null } | null;
}
export interface IntercomArticle {
  id: string | number;
  title?: string | null;
  description?: string | null;
  body?: string | null;
  state?: string | null;
  url?: string | null;
  updated_at: number;
}
export interface IntercomCompany {
  id: string;
  company_id?: string | null;
  name?: string | null;
  plan?: { name?: string | null } | null;
  size?: number | null;
  industry?: string | null;
  website?: string | null;
  monthly_spend?: number | null;
  user_count?: number | null;
  session_count?: number | null;
  custom_attributes?: Record<string, unknown> | null;
  updated_at: number;
}

// ── Text ─────────────────────────────────────────────────────────────────────

function authorLabel(a: Author | null | undefined, admins: Map<string, IntercomAdmin>): string {
  if (!a) return "Unknown";
  const admin = a.id !== undefined && a.id !== null ? admins.get(String(a.id)) : undefined;
  const name = a.name || admin?.name || a.email || "Unknown";
  const role = a.type === "admin" ? "teammate" : a.type === "bot" ? "bot" : a.type === "user" || a.type === "lead" || a.type === "contact" ? "customer" : a.type ?? "user";
  return `${name} (${role})`;
}

export function intercomConversationTitle(c: IntercomConversation): string {
  const subject = htmlToText(c.title || c.source?.subject || "");
  if (subject) return subject.slice(0, 200);
  const first = htmlToText(c.source?.body).split("\n")[0]?.trim();
  return first ? first.slice(0, 80) : `Conversation ${c.id}`;
}

function partBody(body: string | null | undefined, attachments: Array<{ name?: string | null }> | null | undefined): string {
  const files = (attachments ?? []).map(a => a.name).filter(Boolean);
  return [htmlToText(body), files.length ? `[Attachments: ${files.join(", ")}]` : null].filter(Boolean).join("\n");
}

/** Chunks for the customer-visible conversation and for teammate-only notes. */
export function intercomConversationChunks(c: IntercomConversation, admins: Map<string, IntercomAdmin>): { publicChunks: ChunkInput[]; noteChunks: ChunkInput[] } {
  const title = intercomConversationTitle(c);
  const updated = fromUnix(c.updated_at);
  const assignee = c.admin_assignee_id ? admins.get(String(c.admin_assignee_id))?.name ?? `Admin ${c.admin_assignee_id}` : "Unassigned";
  const tags = (c.tags?.tags ?? []).map(t => t.name).filter(Boolean);
  const header = [
    `Intercom conversation: ${title}`,
    `State: ${c.state ?? "unknown"}${c.priority === "priority" ? " · Priority" : ""}`,
    `Customer: ${c.source?.author ? `${c.source.author.name || "Unknown"}${c.source.author.email ? ` <${c.source.author.email}>` : ""}` : "Unknown"}`,
    `Assignee: ${assignee}`,
    tags.length ? `Tags: ${tags.join(", ")}` : null,
    `Started: ${formatStamp(fromUnix(c.created_at))} · Updated: ${formatStamp(updated)}`,
  ]
    .filter(Boolean)
    .join("\n");
  const publicChunks: ChunkInput[] = [{ content: header, sourceUpdatedAt: updated, metadata: { kind: "conversation_header" } }];
  const notes: ChunkInput[] = [];

  const opening = partBody(c.source?.body, c.source?.attachments);
  if (opening) {
    const at = fromUnix(c.created_at);
    publicChunks.push(
      ...messageChunks({ prefix: `Conversation "${title}" · ${formatStamp(at)} · ${authorLabel(c.source?.author, admins)} wrote:`, body: opening, at, metadata: { partId: c.source?.id ?? "source" } })
    );
  }
  const parts = [...(c.conversation_parts?.conversation_parts ?? [])].sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0));
  for (const p of parts) {
    if (p.redacted) continue;
    const body = partBody(p.body, p.attachments);
    if (!body) continue; // assignments, state changes and other events without text
    const at = fromUnix(p.created_at);
    const isNote = p.part_type === "note";
    const prefix = `Conversation "${title}" · ${formatStamp(at)} · ${authorLabel(p.author, admins)} ${isNote ? "added an internal note" : "replied"}:`;
    (isNote ? notes : publicChunks).push(...messageChunks({ prefix, body, at, metadata: { partId: p.id, partType: p.part_type ?? null } }));
  }
  const noteChunks = notes.length
    ? [{ content: `Internal notes on Intercom conversation: ${title} (visible to Intercom teammates only)`, sourceUpdatedAt: updated, metadata: { kind: "conversation_header" } }, ...notes]
    : [];
  return { publicChunks, noteChunks };
}

export function intercomCompanyText(c: IntercomCompany): string {
  const custom = Object.entries(c.custom_attributes ?? {})
    .filter(([, v]) => v !== null && v !== undefined && v !== "" && typeof v !== "object")
    .slice(0, 40)
    .map(([k, v]) => `${k}: ${String(v).slice(0, 200)}`);
  return [
    `Company: ${c.name || c.company_id || c.id}`,
    c.plan?.name ? `Plan: ${c.plan.name}` : null,
    c.industry ? `Industry: ${c.industry}` : null,
    c.size ? `Size: ${c.size} employees` : null,
    c.website ? `Website: ${c.website}` : null,
    typeof c.user_count === "number" ? `People in Intercom: ${c.user_count}` : null,
    typeof c.session_count === "number" ? `Sessions: ${c.session_count}` : null,
    typeof c.monthly_spend === "number" && c.monthly_spend > 0 ? `Monthly spend: ${c.monthly_spend}` : null,
    custom.length ? `\nAttributes:\n${custom.join("\n")}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

// ── Access ───────────────────────────────────────────────────────────────────

export function teammateAccess(admins: IntercomAdmin[], me: IntercomAdmin | null): DocumentAccessInput {
  const principals: AccessPrincipal[] = [];
  const seen = new Set<string>();
  for (const a of [...admins, ...(me ? [me] : [])]) {
    const id = String(a.id);
    if (seen.has(id)) continue;
    seen.add(id);
    principals.push({ type: "external_user", provider: INTERCOM_PROVIDER, id });
    if (a.email) principals.push({ type: "email", id: a.email.toLowerCase() });
  }
  return { mode: "restricted", principals };
}

// ── Sync ─────────────────────────────────────────────────────────────────────

export async function syncIntercom(sourceId: string, ctx: ConnectorSyncContext): Promise<ConnectorSyncResult | void> {
  return runIntercomSync(sourceId, ctx);
}

export async function runIntercomSync(sourceId: string, ctx: ConnectorSyncContext, deps: IntercomSyncDeps = {}): Promise<ConnectorSyncResult | void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, userId: true, config: true, syncCursor: true },
  });
  if (!source) return;
  const { runId } = ctx;
  const client: IntercomClient = await intercomClientForSource(source.id, deps);
  const checkTime = deadline(budgetMs(deps.budgetMs), deps.now);
  const now = (deps.now ?? Date.now)();
  const cursor = readIntercomCursor(source.syncCursor);
  const hint = readIntercomHint(ctx.hint);
  const saveCursor = () => prisma.source.updateMany({ where: { id: source.id }, data: { syncCursor: cursor as object } });
  const config = { ...((source.config ?? {}) as Record<string, unknown>) };

  // Who connected, and the teammates (who may read internal notes and drafts).
  const me = await client.get<IntercomAdmin>("/me");
  await recordExternalIdentity(source.userId, INTERCOM_PROVIDER, me.id, me.email);
  const appId = me.app?.id_code ?? (typeof config.intercomAppId === "string" ? config.intercomAppId : "");
  if (config.intercomAdminId !== String(me.id) || (appId && config.intercomAppId !== appId)) {
    await prisma.source.updateMany({ where: { id: source.id }, data: { config: { ...config, intercomAdminId: String(me.id), intercomAppId: appId } } });
  }
  const adminList = (await client.get<{ admins?: IntercomAdmin[] }>("/admins")).admins ?? [];
  const admins = new Map(adminList.map(a => [String(a.id), a]));
  const teammatesOnly = teammateAccess(adminList, me);
  const teammatesKey = accessFingerprint(teammatesOnly);
  if (cursor.teammatesKey && cursor.teammatesKey !== teammatesKey) {
    const restricted = await prisma.document.findMany({ where: { sourceId: source.id, aclMode: "restricted" }, select: { id: true } });
    for (const d of restricted) await applyDocumentAccess(prisma, d.id, teammatesOnly);
  }
  cursor.teammatesKey = teammatesKey;
  await saveCursor();

  const existing = await loadExisting(source.id);
  const remove = async (externalIds: string[]) => {
    const present = externalIds.filter(id => existing.has(id));
    if (present.length === 0) return;
    await deleteDocuments({ runId, sourceId: source.id, externalIds: present });
    for (const id of present) existing.delete(id);
  };
  const conversationUrl = (id: string) => (appId ? `https://app.intercom.com/a/apps/${encodeURIComponent(appId)}/inbox/inbox/conversation/${encodeURIComponent(id)}` : null);

  const writeConversation = async (c: IntercomConversation) => {
    const publicId = intercomConversationId(c.id);
    const notesId = intercomNotesId(c.id);
    const updated = fromUnix(c.updated_at);
    const { publicChunks, noteChunks } = intercomConversationChunks(c, admins);
    const title = intercomConversationTitle(c);
    const metadata = { ...scopeMetadata(INTERCOM_PROVIDER, []), conversationId: c.id, state: c.state ?? null };
    await upsertDocument({
      runId,
      sourceId: source.id,
      externalId: publicId,
      title,
      url: conversationUrl(c.id),
      fileType: "intercom_conversation",
      content: "",
      chunks: publicChunks,
      sourceUpdatedAt: updated,
      access: { mode: "source" },
      metadata,
    });
    existing.set(publicId, { id: "", sourceUpdatedAt: updated, indexStatus: "indexed", fileType: "intercom_conversation" });
    if (noteChunks.length) {
      await upsertDocument({
        runId,
        sourceId: source.id,
        externalId: notesId,
        title: `${title} (internal notes)`,
        url: conversationUrl(c.id),
        fileType: "intercom_notes",
        content: "",
        chunks: noteChunks,
        sourceUpdatedAt: updated,
        access: teammatesOnly,
        metadata: { ...metadata, internal: true },
      });
    } else {
      await remove([notesId]);
    }
  };

  const fetchConversation = async (id: string): Promise<IntercomConversation | null> => {
    try {
      return await client.get<IntercomConversation>(`/conversations/${encodeURIComponent(id)}?display_as=plaintext`);
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return null;
      throw err;
    }
  };

  let paused = false;
  try {
    for (const id of new Set(hint?.conversationIds ?? [])) {
      checkTime();
      const c = await fetchConversation(id);
      if (c) await writeConversation(c);
      else await remove([intercomConversationId(id), intercomNotesId(id)]);
    }

    // ── Conversations updated since the last pass ──
    const state = (cursor.conversations ??= {});
    const since = state.since ?? Math.floor(now / 1000) - backfillDays() * 86400;
    const running = (state.running ??= {});
    for (;;) {
      checkTime();
      const page = await client.post<{ conversations?: Array<{ id: string; updated_at: number }>; pages?: { next?: { starting_after?: string | null } | null } }>(
        "/conversations/search",
        {
          query: { field: "updated_at", operator: ">", value: since },
          pagination: { per_page: SEARCH_PAGE, ...(running.startingAfter ? { starting_after: running.startingAfter } : {}) },
        }
      );
      for (const hit of page.conversations ?? []) {
        checkTime();
        if (!running.max || hit.updated_at > running.max) running.max = hit.updated_at;
        if (isFresh(existing, intercomConversationId(hit.id), fromUnix(hit.updated_at))) continue;
        const c = await fetchConversation(hit.id);
        if (c) await writeConversation(c);
      }
      running.startingAfter = page.pages?.next?.starting_after ?? null;
      await saveCursor();
      if (!running.startingAfter) break;
    }
    state.since = Math.max(since, running.max ?? since);
    delete state.running;
    await saveCursor();

    if (ctx.trigger !== "webhook") {
      // ── Help Center articles (full listing: there is no updated-since filter) ──
      const seenArticles = new Set<string>();
      let complete = false;
      try {
        for (let pageNo = 1; ; pageNo++) {
          checkTime();
          const page = await client.get<{ data?: IntercomArticle[]; pages?: { total_pages?: number } }>(`/articles?page=${pageNo}&per_page=50`);
          for (const a of page.data ?? []) {
            checkTime();
            const externalId = intercomArticleId(a.id);
            seenArticles.add(externalId);
            const updated = fromUnix(a.updated_at);
            if (isFresh(existing, externalId, updated)) continue;
            const title = a.title?.trim() || `Article ${a.id}`;
            const draft = a.state !== "published";
            await upsertDocument({
              runId,
              sourceId: source.id,
              externalId,
              title,
              url: a.url ?? null,
              fileType: "intercom_article",
              content: [`Help Center article: ${title}${draft ? " (draft)" : ""}`, a.description?.trim() || null, "", htmlToText(a.body) || "No article text."].filter(l => l !== null).join("\n"),
              sourceUpdatedAt: updated,
              access: draft ? teammatesOnly : { mode: "source" },
              metadata: { ...scopeMetadata(INTERCOM_PROVIDER, []), articleId: String(a.id), draft },
            });
            existing.set(externalId, { id: "", sourceUpdatedAt: updated, indexStatus: "indexed", fileType: "intercom_article" });
          }
          if (!page.pages?.total_pages || pageNo >= page.pages.total_pages || (page.data ?? []).length === 0) break;
        }
        complete = true;
      } catch (err) {
        // No Help Center on this plan, or the app lacks the articles permission.
        if (!(err instanceof HttpError) || (err.status !== 403 && err.status !== 404)) throw err;
      }
      if (complete) await remove([...existing.keys()].filter(id => id.startsWith("intercom-article-") && !seenArticles.has(id)));

      // ── Company summaries, once a day ──
      const companies = (cursor.companies ??= {});
      if (companies.nextPage || !companies.syncedAt || now - Date.parse(companies.syncedAt) > COMPANIES_EVERY_MS) {
        const startedAtFirstPage = !companies.nextPage;
        const seen = new Set<string>();
        let pageNo = companies.nextPage ?? 1;
        let done = false;
        try {
          for (;;) {
            checkTime();
            const page = await client.post<{ data?: IntercomCompany[]; pages?: { total_pages?: number } }>(`/companies/list?page=${pageNo}&per_page=50`, {});
            for (const co of page.data ?? []) {
              const externalId = intercomCompanyId(co.id);
              seen.add(externalId);
              const updated = fromUnix(co.updated_at);
              if (isFresh(existing, externalId, updated)) continue;
              checkTime();
              await upsertDocument({
                runId,
                sourceId: source.id,
                externalId,
                title: `Company: ${co.name || co.company_id || co.id}`,
                url: appId ? `https://app.intercom.com/a/apps/${encodeURIComponent(appId)}/companies/${encodeURIComponent(co.id)}` : null,
                fileType: "intercom_company",
                content: intercomCompanyText(co),
                sourceUpdatedAt: updated,
                access: { mode: "source" },
                metadata: { ...scopeMetadata(INTERCOM_PROVIDER, []), companyId: co.id },
              });
              existing.set(externalId, { id: "", sourceUpdatedAt: updated, indexStatus: "indexed", fileType: "intercom_company" });
            }
            const total = page.pages?.total_pages ?? 1;
            if (pageNo >= total || (page.data ?? []).length === 0) {
              done = true;
              break;
            }
            pageNo++;
            companies.nextPage = pageNo;
            await saveCursor();
          }
        } catch (err) {
          if (err instanceof OutOfTime) throw err;
          if (!(err instanceof HttpError) || (err.status !== 403 && err.status !== 404)) throw err;
          done = true; // the app has no access to companies
        }
        if (done) {
          if (startedAtFirstPage && seen.size > 0) await remove([...existing.keys()].filter(id => id.startsWith("intercom-company-") && !seen.has(id)));
          companies.nextPage = null;
          companies.syncedAt = new Date(now).toISOString();
          await saveCursor();
        }
      }

      // ── Daily reconcile: conversations deleted in Intercom ──
      if (ctx.trigger === "manual" || !cursor.reconciledAt || now - Date.parse(cursor.reconciledAt) > RECONCILE_EVERY_MS) {
        const stored = [...existing.keys()].filter(id => id.startsWith("intercom-conversation-") && !id.endsWith("-notes")).map(id => id.slice("intercom-conversation-".length));
        for (let i = 0; i < stored.length; i += SEARCH_PAGE) {
          checkTime();
          const batch = stored.slice(i, i + SEARCH_PAGE);
          const found = await client.post<{ conversations?: Array<{ id: string }> }>("/conversations/search", {
            query: { field: "id", operator: "IN", value: batch },
            pagination: { per_page: SEARCH_PAGE },
          });
          const live = new Set((found.conversations ?? []).map(c => String(c.id)));
          const gone = batch.filter(id => !live.has(id));
          await remove(gone.flatMap(id => [intercomConversationId(id), intercomNotesId(id)]));
        }
        cursor.reconciledAt = new Date(now).toISOString();
        await saveCursor();
      }
    }
  } catch (err) {
    await saveCursor().catch(() => undefined);
    if (!(err instanceof OutOfTime)) throw err;
    paused = true;
  }

  if (paused) {
    await (deps.continueLater ?? continueLater)(source).catch(err =>
      console.error("[Intercom] Could not queue the continuation:", err instanceof Error ? err.message : err)
    );
    return { status: "partial", error: "Still indexing Intercom: this run stopped at its time limit and the sync continues automatically." };
  }
  return { status: "succeeded" };
}
