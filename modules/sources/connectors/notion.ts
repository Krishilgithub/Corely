/**
 * Notion connector (Wave 2, B2): CON-05, CON-06, CON-13, CON-16, CON-18, CON-02 (source mode).
 *
 * Uses the current Notion API (@notionhq/client 5.x, Notion-Version 2025-09-03): databases hold
 * data sources, rows are read with dataSources.query (the legacy databases/{id}/query is gone) and
 * search returns pages and data sources. Writes only through the ingestion pipeline.
 *
 * One document per page or database row: title, the row's properties ("Status: Done"), the full
 * block tree (headings, lists, to-dos, toggles, callouts, quotes, code, equations, tables, columns,
 * synced blocks, bookmarks, captions) and the text of small Notion-hosted file/PDF blocks.
 * sourceUpdatedAt = last_edited_time (CON-13).
 *
 * Runs:
 *  - FULL (on connect, then every NOTION_FULL_RESYNC_HOURS, default 24): lists every shared page and
 *    every data source's rows. A page whose last_edited_time matches the indexed copy is not re-read;
 *    its stored text is re-upserted to mark it seen. Then purgeUnseen removes pages that were deleted
 *    or unshared (CON-06). Skipped if the listing was cut short (time budget, Notion's search limit).
 *  - INCREMENTAL: search sorted by last_edited_time (newest first) down to the cursor minus 5 min
 *    (Notion rounds edit times to the minute) plus rows edited since then in each data source.
 *  - WEBHOOK (app/api/webhooks/notion → Source.syncCursor.pending): re-read the pages/data sources an
 *    event named; delete deleted pages and the pages and rows below them.
 *
 * Access: pages reach Noviant because someone shared them with the integration, so documents follow
 * the source's visibility (mode "source"); metadata records the parent and the Notion workspace.
 */
import { Client } from "@notionhq/client";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { withRetry, isTransientError, errorStatus } from "@/lib/retry";
import { scopeMetadata } from "@/lib/document-scope";
import type { ConnectorSync, ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { upsertDocument, deleteDocuments, purgeUnseen, type DocumentAccessInput } from "@/modules/sources/pipeline";
import {
  canReuseIndexed,
  collectDescendants,
  collectFiles,
  fetchBlockTree,
  incrementalThreshold,
  isFullRunDue,
  isOlderThan,
  laterIso,
  NOTION_CURSOR_MARGIN_MS,
  pageTitle,
  parentInfo,
  propertiesToText,
  renderBlocks,
  richText,
  type ChildPage,
  type NotionObject,
} from "./notion-blocks";
import {
  appendPending,
  drainPending,
  errorMessage,
  patchCursor,
  pendingFromHint,
  readCursor,
  reusableDocument,
  runStartedAt,
  SyncBudget,
  type PendingItem,
} from "./slack-notion-state";
import { downloadWithLimit, extractFileText, fileKindOf } from "./slack-notion-files";

/** Pinned so a client upgrade cannot silently change response shapes. */
export const NOTION_VERSION = "2025-09-03";

/** Hosts Notion serves uploaded files from (signed URLs). External file links are never fetched. */
const NOTION_FILE_HOSTS = ["amazonaws.com", "notion.so", "notion-static.com", "notionusercontent.com"];

const HOUR = 3_600_000;
const ACCESS: DocumentAccessInput = { mode: "source" };

export interface NotionCursor {
  /** Newest last_edited_time seen by a completed run. */
  lastEditedCursor?: string;
  /** Start of the last completed full listing. */
  lastFullAt?: string;
}

interface ListResult {
  results: unknown[];
  has_more: boolean;
  next_cursor: string | null;
  request_status?: { type?: string };
}

/** The Notion calls the connector makes (injected in tests). */
export interface NotionApi {
  search(args: { filter: "page" | "data_source"; startCursor?: string; newestFirst?: boolean }): Promise<ListResult>;
  /** null when the page is gone or no longer shared (404). */
  retrievePage(pageId: string): Promise<NotionObject | null>;
  listChildren(blockId: string, cursor: string | undefined): Promise<ChildPage>;
  queryDataSource(dataSourceId: string, args: { startCursor?: string; editedSince?: string }): Promise<ListResult>;
  retrieveDataSource(dataSourceId: string): Promise<NotionObject | null>;
  retrieveDatabase(databaseId: string): Promise<NotionObject | null>;
}

class NotionAuthError extends Error {
  constructor() {
    super("Notion access was revoked or expired. Reconnect Notion from the Sources page.");
    this.name = "NotionAuthError";
  }
}

/** The real API: one SDK client, Noviant's retry policy, ~3 requests/second (Notion's average limit). */
export function createNotionApi(token: string): NotionApi {
  const client = new Client({ auth: token, notionVersion: NOTION_VERSION, retry: false, timeoutMs: 60_000 });
  const recent: number[] = [];
  const throttle = async () => {
    const now = Date.now();
    while (recent.length > 0 && recent[0] <= now - 1000) recent.shift();
    if (recent.length >= 3) await new Promise(r => setTimeout(r, recent[0] + 1000 - now));
    recent.push(Date.now());
  };
  const call = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await withRetry(async () => {
        await throttle();
        return fn();
      }, { retries: 5 });
    } catch (err) {
      if (errorStatus(err) === 401) throw new NotionAuthError();
      throw err;
    }
  };
  const orNull = async <T>(fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await call(fn);
    } catch (err) {
      const status = errorStatus(err);
      if (status === 404 || status === 403) return null;
      throw err;
    }
  };

  return {
    search: ({ filter, startCursor, newestFirst }) =>
      call(() =>
        client.search({
          filter: { property: "object", value: filter },
          page_size: 100,
          start_cursor: startCursor,
          ...(newestFirst ? { sort: { timestamp: "last_edited_time", direction: "descending" } } : {}),
        })
      ) as Promise<ListResult>,
    retrievePage: pageId => orNull(() => client.pages.retrieve({ page_id: pageId })) as Promise<NotionObject | null>,
    listChildren: (blockId, cursor) =>
      call(() => client.blocks.children.list({ block_id: blockId, page_size: 100, start_cursor: cursor })) as Promise<ChildPage>,
    queryDataSource: (dataSourceId, { startCursor, editedSince }) =>
      call(() =>
        client.dataSources.query({
          data_source_id: dataSourceId,
          page_size: 100,
          start_cursor: startCursor,
          result_type: "page",
          ...(editedSince ? { filter: { timestamp: "last_edited_time", last_edited_time: { on_or_after: editedSince } } } : {}),
        })
      ) as Promise<ListResult>,
    retrieveDataSource: id => orNull(() => client.dataSources.retrieve({ data_source_id: id })) as Promise<NotionObject | null>,
    retrieveDatabase: id => orNull(() => client.databases.retrieve({ database_id: id })) as Promise<NotionObject | null>,
  };
}

export interface NotionSyncDeps {
  api?: NotionApi;
  budget?: SyncBudget;
}

export const syncNotion: ConnectorSync = (sourceId, ctx) => runNotionSync(sourceId, ctx);

export async function runNotionSync(sourceId: string, ctx: ConnectorSyncContext, deps: NotionSyncDeps = {}): Promise<ConnectorSyncResult | void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, accessToken: true, config: true },
  });
  if (!source) return;
  if (!source.accessToken) throw new Error("Notion is not connected (no access token). Reconnect Notion from the Sources page.");
  const api = deps.api ?? createNotionApi(decrypt(source.accessToken));

  const pending = [...(await drainPending(sourceId)), ...pendingFromHint(ctx.hint)];
  try {
    return await new NotionSync(source, api, ctx, pending, deps.budget ?? new SyncBudget()).run();
  } catch (err) {
    if (pending.length > 0) await appendPending([sourceId], pending).catch(() => undefined);
    throw err;
  }
}

function envNumber(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const isPage = (v: unknown): v is NotionObject =>
  Boolean(v && typeof v === "object" && (v as NotionObject).object === "page" && "properties" in (v as NotionObject));
const isTrashed = (page: NotionObject) => page.in_trash === true || page.archived === true || page.is_archived === true;

type ReuseMode = "full" | "changed" | "force";

interface DataSourceInfo {
  title: string;
  databaseId: string | null;
  /** The page (or block) the database sits on, so rows join that page's tree for project scopes. */
  parentPageId: string | null;
}

class NotionSync {
  private runStart = new Date();
  private cursor: Partial<NotionCursor> = {};
  private maxEdited: string | undefined;
  private listingComplete = true;
  private failures = 0;
  private readonly processed = new Set<string>();
  private readonly dataSources = new Map<string, DataSourceInfo | null>();
  private readonly config: { notionWorkspaceId?: string; workspaceName?: string };

  constructor(
    private readonly source: { id: string; workspaceId: string; config: unknown },
    private readonly api: NotionApi,
    private readonly ctx: ConnectorSyncContext,
    private readonly pending: PendingItem[],
    private readonly budget: SyncBudget
  ) {
    this.config = (source.config && typeof source.config === "object" ? source.config : {}) as typeof this.config;
  }

  private get sourceId() {
    return this.source.id;
  }

  async run(): Promise<ConnectorSyncResult | void> {
    this.runStart = await runStartedAt(this.ctx.runId);
    this.cursor = await readCursor<NotionCursor>(this.sourceId);

    const overflow = this.pending.some(i => i.k === "overflow");
    const leftover = await this.processPending();
    const targetedOnly = this.ctx.trigger === "webhook" && this.pending.length > 0 && !overflow;

    if (!targetedOnly) {
      const force = Boolean((this.ctx.hint as { full?: unknown } | undefined)?.full);
      const full = isFullRunDue({
        trigger: this.ctx.trigger,
        lastFullAt: this.cursor.lastFullAt,
        now: this.runStart.getTime(),
        everyMs: envNumber("NOTION_FULL_RESYNC_HOURS", 24) * HOUR,
        force,
      });
      if (full || !this.cursor.lastEditedCursor) await this.fullRun();
      else await this.incrementalRun();
    }

    if (leftover.length > 0) await appendPending([this.sourceId], leftover);
    if (this.budget.stopped || leftover.length > 0) {
      const { enqueueFollowupSync } = await import("@/lib/jobs/register/slack-notion");
      await enqueueFollowupSync(this.source, this.ctx.trigger === "webhook" ? "webhook" : "schedule", 5_000);
      return { status: "partial", error: "Notion sync is still catching up; it continues automatically." };
    }
    if (this.failures > 0) {
      return { status: "partial", error: `${this.failures} Notion page(s) could not be read and will be retried on the next sync.` };
    }
  }

  // ── Listing ────────────────────────────────────────────────────────────────

  private async *searchAll(filter: "page" | "data_source", newestFirst = false): AsyncGenerator<NotionObject> {
    let cursor: string | undefined;
    do {
      const res = await this.api.search({ filter, startCursor: cursor, newestFirst });
      if (res.request_status?.type === "incomplete") this.listingComplete = false;
      for (const r of res.results) if (r && typeof r === "object") yield r as NotionObject;
      cursor = res.has_more ? res.next_cursor ?? undefined : undefined;
    } while (cursor);
  }

  private async *rowsOf(dataSourceId: string, editedSince?: string): AsyncGenerator<NotionObject> {
    let cursor: string | undefined;
    do {
      const res = await this.api.queryDataSource(dataSourceId, { startCursor: cursor, editedSince });
      if (res.request_status?.type === "incomplete") this.listingComplete = false;
      for (const r of res.results) if (isPage(r)) yield r;
      cursor = res.has_more ? res.next_cursor ?? undefined : undefined;
    } while (cursor);
  }

  private async fullRun() {
    for await (const page of this.searchAll("page")) {
      if (this.budget.exceeded()) break;
      if (isPage(page)) await this.handle(page, "full");
    }
    if (!this.budget.stopped) {
      outer: for await (const ds of this.searchAll("data_source")) {
        if (isTrashed(ds)) continue;
        for await (const row of this.rowsOf(str(ds.id))) {
          if (this.budget.exceeded()) break outer;
          await this.handle(row, "full");
        }
      }
    }
    if (this.budget.stopped || !this.listingComplete) return;
    await purgeUnseen({ runId: this.ctx.runId, sourceId: this.sourceId });
    await patchCursor(this.sourceId, {
      lastFullAt: this.runStart.toISOString(),
      lastEditedCursor: laterIso(this.cursor.lastEditedCursor, this.maxEdited) ?? this.runStart.toISOString(),
    });
  }

  private async incrementalRun() {
    const threshold = incrementalThreshold(this.cursor.lastEditedCursor);
    if (!threshold) return this.fullRun();
    for await (const page of this.searchAll("page", true)) {
      if (this.budget.exceeded()) break;
      if (!isPage(page)) continue;
      if (isOlderThan(str(page.last_edited_time), threshold)) break;
      await this.handle(page, "changed");
    }
    if (!this.budget.stopped) {
      outer: for await (const ds of this.searchAll("data_source")) {
        if (isTrashed(ds)) continue;
        for await (const row of this.rowsOf(str(ds.id), threshold.toISOString())) {
          if (this.budget.exceeded()) break outer;
          await this.handle(row, "changed");
        }
      }
    }
    if (!this.budget.stopped) {
      await patchCursor(this.sourceId, { lastEditedCursor: laterIso(this.cursor.lastEditedCursor, this.maxEdited) });
    }
  }

  /**
   * Index one listed page once per run; a failing page keeps its last good copy.
   * mode "full": reuse an unchanged, recently read copy; "changed": reuse an unchanged copy
   * (incremental overlap window); "force": always re-read (webhook named this page).
   */
  private async handle(page: NotionObject, mode: ReuseMode) {
    const id = str(page.id);
    if (!id || this.processed.has(id)) return;
    this.processed.add(id);
    if (isTrashed(page)) return; // not marked seen → purged by a full run
    try {
      await this.indexPage(page, mode);
    } catch (err) {
      if (err instanceof NotionAuthError || isTransientError(err)) throw err;
      this.failures++;
      console.warn(`[Notion] Could not index page ${id}: ${errorMessage(err)}`);
      // Keep the previous copy searchable (and seen, so a full run does not purge it).
      const prev = await reusableDocument(this.sourceId, id);
      if (prev) {
        await upsertDocument({
          runId: this.ctx.runId, sourceId: this.sourceId, externalId: id, title: prev.title, content: prev.content,
          sourceUpdatedAt: prev.sourceUpdatedAt, url: str(page.url) || null, fileType: "notion_page", access: ACCESS,
          metadata: await this.metadata(page, prev.title),
        });
      }
    }
  }

  // ── Pages ──────────────────────────────────────────────────────────────────

  private async dataSource(id: string): Promise<DataSourceInfo | null> {
    if (this.dataSources.has(id)) return this.dataSources.get(id) ?? null;
    const ds = await this.api.retrieveDataSource(id);
    let info: DataSourceInfo | null = null;
    if (ds) {
      const parent = (ds.parent ?? {}) as NotionObject;
      const dbParent = (ds.database_parent ?? {}) as NotionObject;
      info = {
        title: richText(ds.title) || "Untitled database",
        databaseId: str(parent.database_id) || null,
        parentPageId: str(dbParent.page_id) || str(dbParent.block_id) || null,
      };
    }
    this.dataSources.set(id, info);
    return info;
  }

  private async metadata(page: NotionObject, title: string): Promise<Record<string, unknown>> {
    const parent = parentInfo(page);
    const ds = parent.dataSourceId ? await this.dataSource(parent.dataSourceId) : null;
    const parentId = parent.dataSourceId ? ds?.parentPageId ?? parent.databaseId ?? parent.dataSourceId : parent.id;
    return {
      ...scopeMetadata("notion", [{ type: "page", id: str(page.id), name: title }], { parentId }),
      parentType: parent.type,
      ...(parent.dataSourceId ? { dataSourceId: parent.dataSourceId, databaseId: parent.databaseId ?? ds?.databaseId ?? null } : {}),
      ...(ds ? { databaseTitle: ds.title } : {}),
      notionWorkspaceId: this.config.notionWorkspaceId ?? null,
      ...(this.config.workspaceName ? { notionWorkspaceName: this.config.workspaceName } : {}),
      createdTime: str(page.created_time) || null,
      lastEditedTime: str(page.last_edited_time) || null,
    };
  }

  /** Read and index one page/row (see handle() for `mode`). */
  private async indexPage(page: NotionObject, mode: ReuseMode) {
    const id = str(page.id);
    const lastEdited = str(page.last_edited_time);
    this.maxEdited = laterIso(this.maxEdited, lastEdited);
    const title = pageTitle(page);
    const base = {
      runId: this.ctx.runId,
      sourceId: this.sourceId,
      externalId: id,
      url: str(page.url) || null,
      fileType: "notion_page",
      sourceUpdatedAt: lastEdited ? new Date(lastEdited) : null,
      access: ACCESS,
    };

    if (mode !== "force") {
      const maxAge = mode === "full" ? envNumber("NOTION_REREAD_DAYS", 7) * 24 * HOUR : undefined;
      const prev = await reusableDocument(this.sourceId, id);
      if (prev && canReuseIndexed(prev, lastEdited, this.runStart.getTime(), maxAge)) {
        await upsertDocument({ ...base, title: prev.title, content: prev.content, metadata: await this.metadata(page, prev.title) });
        return;
      }
    }

    const tree = await fetchBlockTree((blockId, cursor) => this.api.listChildren(blockId, cursor), id);
    const body = renderBlocks(tree).trim();
    const props = parentInfo(page).dataSourceId || parentInfo(page).databaseId ? propertiesToText(page) : "";
    const attachments = await this.attachmentTexts(tree);
    if (!body && !props && attachments.length === 0) {
      // Nothing beyond a title: not worth a document (and an emptied page loses its old one).
      await deleteDocuments({ runId: this.ctx.runId, sourceId: this.sourceId, externalIds: [id] });
      return;
    }
    const content = [`# ${title}`, props, body, ...attachments].filter(Boolean).join("\n\n");
    await upsertDocument({ ...base, title, content, metadata: await this.metadata(page, title) });
  }

  /** CON-16: text of small Notion-hosted file/PDF blocks (external links are never fetched). */
  private async attachmentTexts(tree: Awaited<ReturnType<typeof fetchBlockTree>>): Promise<string[]> {
    const out: string[] = [];
    for (const ref of collectFiles(tree)) {
      if (ref.hosting !== "file" || !ref.url) continue;
      const kind = fileKindOf({ name: ref.name });
      if (!kind) continue;
      try {
        const { buffer, contentType } = await downloadWithLimit(ref.url, { allowedHosts: NOTION_FILE_HOSTS });
        const text = await extractFileText(buffer, fileKindOf({ name: ref.name, mimeType: contentType }) ?? kind);
        if (text) out.push(`## Attachment: ${ref.name}\n\n${text}`);
      } catch (err) {
        if (isTransientError(err)) throw err;
        console.warn(`[Notion] Skipped attachment in block ${ref.blockId}: ${errorMessage(err)}`);
      }
    }
    return out;
  }

  // ── Deletions ──────────────────────────────────────────────────────────────

  /** Delete these pages/containers' documents and every document below them. */
  private async deleteWithDescendants(ids: string[]) {
    if (ids.length === 0) return;
    const docs = await prisma.document.findMany({ where: { sourceId: this.sourceId }, select: { externalId: true, metadata: true } });
    const rows = docs.map(d => {
      const m = (d.metadata ?? {}) as Record<string, unknown>;
      return {
        externalId: d.externalId,
        parentId: typeof m.parentId === "string" ? m.parentId : null,
        containerIds: [m.dataSourceId, m.databaseId].filter((v): v is string => typeof v === "string"),
      };
    });
    const norm = (v: string) => v.replace(/-/g, "").toLowerCase();
    const targets = new Set(ids.map(norm));
    const direct = docs.filter(d => targets.has(norm(d.externalId))).map(d => d.externalId);
    const all = [...new Set([...direct, ...collectDescendants(rows, ids)])];
    if (all.length > 0) await deleteDocuments({ runId: this.ctx.runId, sourceId: this.sourceId, externalIds: all });
  }

  // ── Targeted work from webhooks ────────────────────────────────────────────

  private async processPending(): Promise<PendingItem[]> {
    const pages = new Set<string>();
    const deleted = new Set<string>();
    const containers = new Map<string, { kind: string; since?: string }>();
    for (const item of this.pending) {
      const id = typeof item.id === "string" ? item.id : "";
      if (!id) continue;
      if (item.k === "page") pages.add(id);
      else if (item.k === "page_deleted" || item.k === "container_deleted") deleted.add(id);
      else if (item.k === "database" || item.k === "data_source") {
        const prev = containers.get(id);
        const t = typeof item.t === "string" ? item.t : undefined;
        // The earliest event time wins; an item without a time means "all rows".
        let since: string | undefined;
        if (!prev) since = t;
        else if (prev.since && t) since = Date.parse(prev.since) < Date.parse(t) ? prev.since : t;
        containers.set(id, { kind: item.k, since });
      }
    }

    await this.deleteWithDescendants([...deleted]);

    const leftover: PendingItem[] = [];
    for (const id of pages) {
      if (deleted.has(id)) continue;
      if (this.budget.exceeded()) {
        leftover.push({ k: "page", id });
        continue;
      }
      const page = await this.api.retrievePage(id);
      if (!page || !isPage(page) || isTrashed(page)) {
        await this.deleteWithDescendants([id]);
        continue;
      }
      await this.handle(page, "force");
    }

    for (const [id, { kind, since }] of containers) {
      if (deleted.has(id)) continue;
      if (this.budget.exceeded()) {
        leftover.push({ k: kind, id, t: since });
        continue;
      }
      const dataSourceIds = await this.dataSourceIdsFor(id, kind);
      if (dataSourceIds === null) {
        await this.deleteWithDescendants([id]); // gone or unshared
        continue;
      }
      const editedSince = since ? new Date(Date.parse(since) - NOTION_CURSOR_MARGIN_MS).toISOString() : undefined;
      for (const dsId of dataSourceIds) {
        for await (const row of this.rowsOf(dsId, editedSince)) {
          if (this.budget.exceeded()) break;
          await this.handle(row, "changed");
        }
      }
    }
    return leftover;
  }

  /** Data sources of a database (or the data source itself). null when neither exists for us. */
  private async dataSourceIdsFor(id: string, kind: string): Promise<string[] | null> {
    const asDataSource = async () => ((await this.api.retrieveDataSource(id)) ? [id] : null);
    const asDatabase = async () => {
      const db = await this.api.retrieveDatabase(id);
      if (!db) return null;
      const list = Array.isArray(db.data_sources) ? (db.data_sources as NotionObject[]) : [];
      return list.map(d => str(d.id)).filter(Boolean);
    };
    return kind === "database" ? (await asDatabase()) ?? (await asDataSource()) : (await asDataSource()) ?? (await asDatabase());
  }
}
