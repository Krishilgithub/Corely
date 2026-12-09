/**
 * Box connector (CON-19, with CON-02 ACLs, CON-05/06 incremental + deletions, CON-10, CON-16 parsers).
 *
 * Indexes the text of the files the connecting person can see in Box, from All Files (folder "0") or the
 * folders in `config.boxFolderIds`:
 *  - PDF, Word, Excel, PowerPoint, text/Markdown/CSV/JSON are downloaded and parsed (modules/sources/parsers);
 *  - other document types Box can read (doc, rtf, odt, pages…) use Box's `extracted_text` representation.
 *
 * Sync model (Source.syncCursor, see BoxCursor):
 *  - Full walk: folder by folder (GET /folders/:id/items, marker paging), resumable across runs (the queue
 *    of folders left is saved). The events stream position is taken BEFORE the walk starts, so changes
 *    made during it are read afterwards. When the walk ends, documents not seen since it began are
 *    removed. Unchanged files (same sha1/etag) are not downloaded again.
 *  - Incremental: GET /events?stream_type=changes from the saved `stream_position`. Changed files are
 *    fetched again (trashed/missing ones removed); a trashed folder removes everything under it; a moved,
 *    renamed, restored or re-shared folder is walked again. A refused stream position, or a weekly
 *    refresh, starts a new full walk (which also refreshes ACLs).
 *  - Webhooks v2 (box-webhooks.ts) remove trashed items at once and queue hinted syncs.
 *
 * Access (see learning/44-asana-dropbox-box.md): an `open` shared link on the file or an ancestor folder
 * → `public`; otherwise `restricted` to the owner, the connecting person, accepted collaborators on the
 * file and every ancestor folder (users by email + Box user id, groups as `external_group`), and for a
 * `company` link the company's email domain.
 */
import { prisma } from "@/lib/db";
import { scopeMetadata } from "@/lib/document-scope";
import type { ConnectorSync, ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { upsertDocument, deleteDocuments, type AccessPrincipal, type DocumentAccessInput } from "@/modules/sources/pipeline";
import {
  checkFileSize,
  cleanText,
  extractText,
  fileKind,
  FileTooLargeError,
  maxFileBytes,
  UnsupportedFileError,
} from "@/modules/sources/parsers";
import {
  BOX_OAUTH,
  OutOfTime,
  ProviderHttpError,
  ProviderReconnectError,
  SkipLog,
  companyDomainOf,
  mergeSourceConfig,
  providerClientForSource,
  readJson,
  syncDeadline,
  type OAuthDeps,
  type ProviderClient,
} from "./asana-dropbox-box-oauth";
import { recordExternalIdentity } from "./asana-dropbox-box-connect";

export const BOX_PROVIDER = "box";
export const BOX_API = "https://api.box.com/2.0";
const FULL_RESYNC_MS = 7 * 24 * 3600_000;
const MAX_RETRY_IDS = 200;
const EVENTS_LIMIT = 500;

export const boxDocId = (fileId: string) => `box-file-${fileId}`;

/** Document types Box can turn into text that our own parsers don't read. */
const REPRESENTATION_EXTENSIONS = new Set(["doc", "rtf", "odt", "ods", "odp", "ppt", "xls", "pages", "numbers", "key", "html", "htm", "xml", "msg", "eml", "wpd", "boxnote"]);

// ── API types ────────────────────────────────────────────────────────────────

export interface BoxSharedLink {
  access?: "open" | "company" | "collaborators" | string | null;
  effective_access?: "open" | "company" | "collaborators" | string | null;
}

export interface BoxItem {
  type: "file" | "folder" | "web_link";
  id: string;
  name: string;
  size?: number;
  modified_at?: string | null;
  content_modified_at?: string | null;
  sha1?: string | null;
  etag?: string | null;
  extension?: string | null;
  item_status?: "active" | "trashed" | "deleted" | string;
  shared_link?: BoxSharedLink | null;
  owned_by?: { id?: string; login?: string | null; name?: string | null } | null;
  has_collaborations?: boolean | null;
  parent?: { id: string } | null;
  path_collection?: { entries?: Array<{ id: string; name?: string }> } | null;
}

export interface BoxCollaboration {
  status?: string;
  accessible_by?: { type?: "user" | "group" | string; id?: string; login?: string | null } | null;
  invite_email?: string | null;
}

export interface BoxEvent {
  event_type?: string;
  source?: { type?: string; id?: string; item_status?: string } | null;
}

export const ITEM_FIELDS =
  "type,id,name,size,modified_at,content_modified_at,sha1,etag,extension,item_status,shared_link,owned_by,has_collaborations,parent,path_collection";

export function boxUrl(path: string, params: Record<string, string | number | null | undefined> = {}): string {
  const u = new URL(`${BOX_API}${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
  return u.toString();
}

/** GET returning null for 404/403 (item gone or no longer visible). */
async function getOrNull<T>(client: ProviderClient, url: string, init?: RequestInit): Promise<T | null> {
  const res = await client.fetch(url, init);
  if (res.status === 404 || res.status === 403 || res.status === 410) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  const body = await readJson(res);
  if (!res.ok) throw new ProviderHttpError(`Box API HTTP ${res.status}`, res.status, body);
  return body as T;
}

// ── Access ───────────────────────────────────────────────────────────────────

export interface BoxAclLayer {
  link: "open" | "company" | null;
  principals: AccessPrincipal[];
}

export function boxLinkAudience(link: BoxSharedLink | null | undefined): "open" | "company" | null {
  const access = link?.effective_access ?? link?.access;
  return access === "open" ? "open" : access === "company" ? "company" : null;
}

export function boxCollabPrincipals(collabs: BoxCollaboration[]): AccessPrincipal[] {
  const out: AccessPrincipal[] = [];
  for (const c of collabs) {
    if (c.status && c.status !== "accepted") continue;
    const who = c.accessible_by;
    if (!who?.id) continue;
    if (who.type === "group") out.push({ type: "external_group", provider: BOX_PROVIDER, id: who.id });
    else {
      out.push({ type: "external_user", provider: BOX_PROVIDER, id: who.id });
      if (who.login) out.push({ type: "email", id: who.login.toLowerCase() });
    }
  }
  return out;
}

/** Combine the file's layer with its ancestors' (collaborators and links are inherited in Box). */
export function boxAccess(input: { layers: BoxAclLayer[]; owner: AccessPrincipal[]; companyDomain: string | null }): DocumentAccessInput {
  if (input.layers.some(l => l.link === "open")) return { mode: "public" };
  const principals: AccessPrincipal[] = [...input.owner];
  for (const l of input.layers) principals.push(...l.principals);
  if (input.layers.some(l => l.link === "company") && input.companyDomain) principals.push({ type: "domain", id: input.companyDomain });
  const seen = new Map<string, AccessPrincipal>();
  for (const p of principals) seen.set(`${p.type}:${p.provider ?? ""}:${p.id}`, p);
  return { mode: "restricted", principals: [...seen.values()] };
}

// ── Cursor & hints ───────────────────────────────────────────────────────────

export interface BoxCursor {
  version: 1;
  /** Events stream position for incremental runs. */
  streamPosition?: string;
  /** A full walk in progress. `startedAt` = start of the run that began it. */
  walk?: { startedAt: string; pending: string[]; marker?: string | null; streamPosition: string };
  fullAt?: string;
  /** Root folders the cursors belong to. */
  rootsKey?: string;
  retry?: string[];
}

export function readBoxCursor(value: unknown): BoxCursor {
  const v = value as Partial<BoxCursor> | null;
  return v && v.version === 1 ? ({ ...v } as BoxCursor) : { version: 1 };
}

export interface BoxSyncHint {
  provider: "box";
  fileIds?: string[];
  folderIds?: string[];
}

export function readBoxHint(value: unknown): BoxSyncHint | null {
  const v = value as Partial<BoxSyncHint> | null;
  return v && v.provider === "box" ? (v as BoxSyncHint) : null;
}

/** Folder events that change what is under the folder (path, sharing or collaborators). */
const FOLDER_REWALK_EVENTS = new Set([
  "ITEM_CREATE", "ITEM_MOVE", "ITEM_COPY", "ITEM_RENAME", "ITEM_UNDELETE_VIA_TRASH", "COLLAB_ADD_COLLABORATOR",
  "COLLAB_REMOVE_COLLABORATOR", "COLLAB_ROLE_CHANGE", "COLLAB_INVITE_COLLABORATOR", "ITEM_SHARED", "ITEM_SHARED_CREATE",
  "ITEM_SHARED_UNSHARE", "ITEM_SHARED_UPDATE", "ITEM_SYNC",
]);
const IGNORED_EVENTS = new Set(["ITEM_PREVIEW", "ITEM_DOWNLOAD", "COMMENT_CREATE", "COMMENT_DELETE", "TASK_ASSIGNMENT_CREATE", "LOCK_CREATE", "LOCK_DESTROY", "TAG_ITEM_CREATE", "ITEM_UNSYNC"]);

export interface BoxEventPlan {
  fileIds: Set<string>;
  trashedFileIds: Set<string>;
  rewalkFolderIds: Set<string>;
  trashedFolderIds: Set<string>;
}

export function planBoxEvents(events: BoxEvent[]): BoxEventPlan {
  const plan: BoxEventPlan = { fileIds: new Set(), trashedFileIds: new Set(), rewalkFolderIds: new Set(), trashedFolderIds: new Set() };
  for (const e of events) {
    const type = e.event_type ?? "";
    const id = e.source?.id;
    if (!id || IGNORED_EVENTS.has(type)) continue;
    const trashed = type === "ITEM_TRASH" || e.source?.item_status === "trashed" || e.source?.item_status === "deleted";
    if (e.source?.type === "file") {
      if (trashed) {
        plan.trashedFileIds.add(id);
        plan.fileIds.delete(id);
      } else {
        plan.trashedFileIds.delete(id);
        plan.fileIds.add(id);
      }
    } else if (e.source?.type === "folder") {
      if (trashed) {
        plan.trashedFolderIds.add(id);
        plan.rewalkFolderIds.delete(id);
      } else if (FOLDER_REWALK_EVENTS.has(type)) {
        plan.trashedFolderIds.delete(id);
        plan.rewalkFolderIds.add(id);
      }
    }
  }
  return plan;
}

// ── Sync ─────────────────────────────────────────────────────────────────────

export interface BoxSyncDeps extends OAuthDeps {
  budgetMs?: number;
  continueLater?: (source: { id: string; workspaceId: string }) => Promise<void>;
  ensureWebhooks?: (input: { sourceId: string; client: ProviderClient; folderIds: string[] }) => Promise<void>;
}

interface StoredDoc {
  id: string;
  rawContent: string | null;
  indexStatus: string;
  metadata: Record<string, unknown>;
}

class SkipFile extends Error {}
class StreamExpired extends Error {}

const folderIdsOf = (metadata: Record<string, unknown>): string[] =>
  Array.isArray(metadata.folderIds) ? (metadata.folderIds as unknown[]).filter((x): x is string => typeof x === "string") : [];

export const syncBox: ConnectorSync = (sourceId, ctx) => runBoxSync(sourceId, ctx);

export async function runBoxSync(sourceId: string, ctx: ConnectorSyncContext, deps: BoxSyncDeps = {}): Promise<ConnectorSyncResult | void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, userId: true, config: true, syncCursor: true },
  });
  if (!source) return;
  const { runId } = ctx;
  const client = await providerClientForSource(BOX_OAUTH, source.id, deps);
  const checkTime = syncDeadline(deps.budgetMs, deps.now);
  const skips = new SkipLog();
  const cursor = readBoxCursor(source.syncCursor);
  const hint = readBoxHint(ctx.hint);
  const saveCursor = async () => {
    await prisma.source.updateMany({ where: { id: source.id }, data: { syncCursor: cursor as object } });
  };

  const me = await client.json<{ id: string; login?: string; name?: string; enterprise?: { id?: string; name?: string } | null }>(
    boxUrl("/users/me", { fields: "id,name,login,enterprise" })
  );
  await recordExternalIdentity(BOX_PROVIDER, source.userId, me.id, me.login);
  const config = (source.config ?? {}) as Record<string, unknown>;
  if (config.boxUserId !== me.id) await mergeSourceConfig(source.id, { boxUserId: me.id, boxLogin: me.login?.toLowerCase() ?? null });
  const companyDomain = me.enterprise?.id ? companyDomainOf(me.login) : null;
  const connecting: AccessPrincipal[] = [{ type: "external_user", provider: BOX_PROVIDER, id: me.id }];
  if (me.login) connecting.push({ type: "email", id: me.login.toLowerCase() });

  const roots = Array.isArray(config.boxFolderIds) && (config.boxFolderIds as unknown[]).length
    ? (config.boxFolderIds as unknown[]).map(String)
    : ["0"];
  const rootsKey = [...roots].sort().join(",");
  const inScope = (pathIds: string[], itemId: string) => roots.includes("0") || roots.includes(itemId) || pathIds.some(id => roots.includes(id));

  // ── Access layers per folder, cached for the run ──
  const folderInfo = new Map<string, { link: "open" | "company" | null; hasCollabs: boolean | null }>();
  const layerCache = new Map<string, Promise<BoxAclLayer>>();
  const listCollabs = async (kind: "files" | "folders", id: string): Promise<AccessPrincipal[] | null> => {
    const body = await getOrNull<{ entries?: BoxCollaboration[] }>(client, boxUrl(`/${kind}/${id}/collaborations`, { fields: "accessible_by,status,role", limit: 1000 }));
    return body ? boxCollabPrincipals(body.entries ?? []) : null;
  };
  const folderLayer = (folderId: string): Promise<BoxAclLayer> => {
    let pending = layerCache.get(folderId);
    if (!pending) {
      pending = (async () => {
        if (folderId === "0") return { link: null, principals: [] };
        let info = folderInfo.get(folderId);
        if (!info) {
          const folder = await getOrNull<BoxItem>(client, boxUrl(`/folders/${folderId}`, { fields: "shared_link,has_collaborations" }));
          info = { link: boxLinkAudience(folder?.shared_link), hasCollabs: folder?.has_collaborations ?? null };
          folderInfo.set(folderId, info);
        }
        // Collaborators we may not list (viewer role): none added, so access stays narrower.
        const principals = info.hasCollabs === false ? [] : (await listCollabs("folders", folderId)) ?? [];
        return { link: info.link, principals };
      })();
      layerCache.set(folderId, pending);
    }
    return pending;
  };
  const accessFor = async (file: BoxItem): Promise<DocumentAccessInput> => {
    const chain = (file.path_collection?.entries ?? []).map(e => e.id);
    const layers = await Promise.all(chain.map(folderLayer));
    const own: BoxAclLayer = {
      link: boxLinkAudience(file.shared_link),
      principals: file.has_collaborations === false ? [] : (await listCollabs("files", file.id)) ?? [],
    };
    const owner = [...connecting];
    if (file.owned_by?.id) owner.push({ type: "external_user", provider: BOX_PROVIDER, id: file.owned_by.id });
    if (file.owned_by?.login) owner.push({ type: "email", id: file.owned_by.login.toLowerCase() });
    return boxAccess({ layers: [...layers, own], owner, companyDomain });
  };

  // ── What we hold ──
  const stored = new Map<string, StoredDoc>();
  for (const d of await prisma.document.findMany({
    where: { sourceId: source.id },
    select: { id: true, externalId: true, rawContent: true, indexStatus: true, metadata: true },
  })) {
    stored.set(d.externalId, { id: d.id, rawContent: d.rawContent, indexStatus: d.indexStatus, metadata: (d.metadata ?? {}) as Record<string, unknown> });
  }
  const failedIds = new Set<string>();
  const removeExternal = async (externalIds: string[]) => {
    const present = [...new Set(externalIds)].filter(id => stored.has(id));
    if (!present.length) return;
    await deleteDocuments({ runId, sourceId: source.id, externalIds: present });
    for (const id of present) stored.delete(id);
  };
  const removeUnderFolder = (folderId: string) =>
    removeExternal([...stored.entries()].filter(([, d]) => folderIdsOf(d.metadata).includes(folderId)).map(([id]) => id));

  // ── Text ──
  const downloadText = async (file: BoxItem): Promise<string> => {
    const kind = fileKind({ fileName: file.name });
    if (kind) {
      const res = await client.fetch(boxUrl(`/files/${file.id}/content`));
      if (res.status === 404 || res.status === 403) throw new SkipFile("could not be downloaded (no download permission)");
      if (!res.ok) throw new ProviderHttpError(`Box download HTTP ${res.status}`, res.status, await readJson(res));
      const data = Buffer.from(await res.arrayBuffer());
      try {
        return await extractText({ data, fileName: file.name });
      } catch (err) {
        if (err instanceof FileTooLargeError || err instanceof UnsupportedFileError) throw err;
        throw new SkipFile("could not be read (damaged or password-protected)");
      }
    }
    // Box's own text extraction for other document types.
    const info = await getOrNull<{ representations?: { entries?: Array<{ representation?: string; status?: { state?: string }; info?: { url?: string }; content?: { url_template?: string } }> } }>(
      client,
      boxUrl(`/files/${file.id}`, { fields: "representations" }),
      { headers: { "x-rep-hints": "[extracted_text]" } }
    );
    const rep = info?.representations?.entries?.find(r => r.representation === "extracted_text");
    if (!rep) throw new UnsupportedFileError("no text representation");
    if (rep.status?.state !== "success" || !rep.content?.url_template) {
      // Ask Box to generate it; we try again next run.
      if (rep.info?.url?.startsWith(BOX_API)) await client.fetch(rep.info.url).then(r => r.body?.cancel()).catch(() => undefined);
      if (rep.status?.state === "error") throw new SkipFile("could not be read by Box");
      throw new Error("Box text extraction is still running");
    }
    const res = await client.fetch(rep.content.url_template.replace("{+asset_path}", ""));
    if (!res.ok) throw new ProviderHttpError(`Box representation HTTP ${res.status}`, res.status, null);
    return cleanText(await res.text());
  };

  const indexFile = async (file: BoxItem): Promise<void> => {
    const externalId = boxDocId(file.id);
    if (file.item_status && file.item_status !== "active") return removeExternal([externalId]);
    const pathIds = (file.path_collection?.entries ?? []).map(e => e.id);
    if (!inScope(pathIds, file.id)) return removeExternal([externalId]);
    const ext = (file.extension ?? file.name.split(".").pop() ?? "").toLowerCase();
    const kind = fileKind({ fileName: file.name });
    if (!kind && !REPRESENTATION_EXTENSIONS.has(ext)) return removeExternal([externalId]); // unsupported: not worth a note
    const prev = stored.get(externalId);
    try {
      checkFileSize(file.size, maxFileBytes());
      const access = await accessFor(file);
      const version = file.sha1 ?? file.etag ?? null;
      const unchanged = prev?.indexStatus === "indexed" && !!prev.rawContent && !!version && prev.metadata.version === version;
      const content = unchanged ? prev!.rawContent! : await downloadText(file);
      if (!content.trim()) throw new SkipFile("had no readable text");
      const folderPath = (file.path_collection?.entries ?? []).filter(e => e.id !== "0").map(e => e.name ?? "").join("/");
      const parentId = file.parent?.id ?? pathIds[pathIds.length - 1] ?? null;
      const metadata = {
        ...scopeMetadata(BOX_PROVIDER, parentId && parentId !== "0" ? [{ type: "folder", id: `box:${parentId}`, name: folderPath.split("/").pop() || undefined }] : []),
        source_type: BOX_PROVIDER,
        document_title: file.name,
        folderIds: pathIds,
        folderPath: folderPath ? `/${folderPath}` : "/",
        version,
        size: file.size ?? null,
      };
      const result = await upsertDocument({
        runId,
        sourceId: source.id,
        externalId,
        title: file.name,
        url: `https://app.box.com/file/${file.id}`,
        fileType: kind ?? ext,
        content,
        sourceUpdatedAt: file.content_modified_at ? new Date(file.content_modified_at) : file.modified_at ? new Date(file.modified_at) : null,
        access,
        metadata,
      });
      if (result.status === "excluded") stored.delete(externalId);
      else stored.set(externalId, { id: result.documentId, rawContent: content, indexStatus: result.status === "failed" ? "failed" : "indexed", metadata });
      failedIds.delete(file.id);
    } catch (err) {
      if (err instanceof OutOfTime) throw err;
      if (err instanceof SkipFile) {
        skips.note(err.message);
        return removeExternal([externalId]);
      }
      if (err instanceof FileTooLargeError) {
        skips.note(`larger than the ${Math.round(err.limit / (1024 * 1024))} MB limit`);
        return removeExternal([externalId]);
      }
      if (err instanceof UnsupportedFileError) return removeExternal([externalId]);
      if (err instanceof ProviderReconnectError) throw err;
      console.warn(`[Box] File ${file.id} failed: ${err instanceof Error ? err.message : err}`);
      skips.failures++;
      failedIds.add(file.id);
      if (prev?.rawContent) {
        await upsertDocument({ runId, sourceId: source.id, externalId, title: file.name, content: prev.rawContent, metadata: prev.metadata });
      }
    }
  };

  const refreshFile = async (fileId: string) => {
    checkTime();
    const file = await getOrNull<BoxItem>(client, boxUrl(`/files/${fileId}`, { fields: ITEM_FIELDS }));
    if (!file) return removeExternal([boxDocId(fileId)]);
    await indexFile(file);
  };

  /** One page of a folder; subfolders are queued. Returns the next marker (null when done). */
  const walkPage = async (folderId: string, marker: string | null, queue: string[]): Promise<string | null | "gone"> => {
    const page = await getOrNull<{ entries?: BoxItem[]; next_marker?: string | null }>(
      client,
      boxUrl(`/folders/${folderId}/items`, { fields: ITEM_FIELDS, limit: 1000, usemarker: "true", marker })
    );
    if (!page) return "gone";
    for (const item of page.entries ?? []) {
      checkTime();
      if (item.type === "folder") {
        folderInfo.set(item.id, { link: boxLinkAudience(item.shared_link), hasCollabs: item.has_collaborations ?? null });
        queue.push(item.id);
      } else if (item.type === "file") await indexFile(item);
    }
    return page.next_marker || null;
  };

  /** Walk a folder subtree in this run (after a folder move/rename/share). */
  const rewalk = async (folderId: string) => {
    const queue = [folderId];
    const seen = new Set<string>();
    while (queue.length) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      let marker: string | null = null;
      for (;;) {
        checkTime();
        const next = await walkPage(id, marker, queue);
        if (next === "gone") {
          await removeUnderFolder(id);
          break;
        }
        if (!next) break;
        marker = next;
      }
    }
  };

  const currentStreamPosition = async (): Promise<string> => {
    const body = await client.json<{ next_stream_position?: string | number }>(boxUrl("/events", { stream_position: "now", stream_type: "changes" }));
    if (body.next_stream_position === undefined) throw new Error("Box did not return a stream position");
    return String(body.next_stream_position);
  };

  const runStartedAt = (await prisma.syncRun.findUnique({ where: { id: runId }, select: { startedAt: true } }))?.startedAt ?? new Date();
  let paused = false;
  try {
    if (cursor.rootsKey !== rootsKey) {
      delete cursor.streamPosition;
      delete cursor.walk;
      cursor.rootsKey = rootsKey;
    }

    // Hinted items (webhooks) and earlier failures first.
    for (const id of new Set([...(hint?.fileIds ?? []), ...(cursor.retry ?? [])])) await refreshFile(id);
    cursor.retry = [];
    for (const id of new Set(hint?.folderIds ?? [])) await rewalk(id);

    const fullDue = !cursor.streamPosition || !!cursor.walk || !cursor.fullAt || Date.now() - Date.parse(cursor.fullAt) > FULL_RESYNC_MS;
    if (!fullDue) {
      try {
        for (let i = 0; i < 100; i++) {
          checkTime();
          const res = await client.fetch(boxUrl("/events", { stream_type: "changes", stream_position: cursor.streamPosition, limit: EVENTS_LIMIT }));
          const body = (await readJson(res)) as { entries?: BoxEvent[]; next_stream_position?: string | number; chunk_size?: number } | null;
          if (res.status === 400 || res.status === 404 || res.status === 410) throw new StreamExpired();
          if (!res.ok || body?.next_stream_position === undefined) throw new ProviderHttpError(`Box events HTTP ${res.status}`, res.status, body);
          const entries = body.entries ?? [];
          const plan = planBoxEvents(entries);
          await removeExternal([...plan.trashedFileIds].map(boxDocId));
          for (const id of plan.trashedFolderIds) await removeUnderFolder(id);
          for (const id of plan.fileIds) await refreshFile(id);
          for (const id of plan.rewalkFolderIds) await rewalk(id);
          cursor.streamPosition = String(body.next_stream_position);
          await saveCursor();
          if (entries.length < EVENTS_LIMIT) break;
        }
      } catch (err) {
        if (!(err instanceof StreamExpired)) throw err;
        delete cursor.streamPosition; // start over with a full walk
      }
    }

    if (!cursor.streamPosition || cursor.walk || fullDue) {
      cursor.walk ??= { startedAt: runStartedAt.toISOString(), pending: [...roots], marker: null, streamPosition: await currentStreamPosition() };
      const walk = cursor.walk;
      await saveCursor();
      while (walk.pending.length) {
        checkTime();
        const folderId = walk.pending[0];
        const queue: string[] = [];
        const next = await walkPage(folderId, walk.marker ?? null, queue);
        walk.pending.push(...queue);
        if (next === "gone" || next === null) {
          walk.pending.shift();
          walk.marker = null;
        } else walk.marker = next;
        await saveCursor();
      }
      const stale = await prisma.document.findMany({
        where: { sourceId: source.id, OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: new Date(walk.startedAt) } }] },
        select: { externalId: true },
      });
      await deleteDocuments({ runId, sourceId: source.id, externalIds: stale.map(d => d.externalId).filter(id => !failedIds.has(id.slice("box-file-".length))) });
      cursor.streamPosition = walk.streamPosition;
      cursor.fullAt = new Date().toISOString();
      delete cursor.walk;
    }
    cursor.retry = [...failedIds].slice(0, MAX_RETRY_IDS);
    await saveCursor();

    const topFolders = roots.includes("0")
      ? (await getOrNull<{ entries?: BoxItem[] }>(client, boxUrl("/folders/0/items", { fields: "type,id", limit: 1000 })))?.entries?.filter(e => e.type === "folder").map(e => e.id) ?? []
      : roots;
    await (deps.ensureWebhooks ?? defaultEnsureWebhooks)({ sourceId: source.id, client, folderIds: topFolders }).catch(err =>
      console.warn("[Box] Webhook setup failed:", err instanceof Error ? err.message : err)
    );
  } catch (err) {
    cursor.retry = [...new Set([...(cursor.retry ?? []), ...failedIds])].slice(0, MAX_RETRY_IDS);
    if (!(err instanceof OutOfTime)) {
      await saveCursor().catch(() => undefined);
      throw err;
    }
    paused = true;
    await saveCursor();
  }

  if (paused) {
    await (deps.continueLater ?? defaultContinueLater)(source).catch(err =>
      console.error("[Box] Could not queue the continuation:", err instanceof Error ? err.message : err)
    );
    return { status: "partial", error: "Still indexing Box: this run stopped at its time limit and the sync continues automatically." };
  }
  return skips.summary();
}

async function defaultContinueLater(source: { id: string; workspaceId: string }) {
  const { scheduleWorkFilesContinuation } = await import("@/lib/jobs/register/work-files");
  await scheduleWorkFilesContinuation(source);
}

async function defaultEnsureWebhooks(input: { sourceId: string; client: ProviderClient; folderIds: string[] }) {
  const { ensureBoxWebhooks } = await import("./box-webhooks");
  await ensureBoxWebhooks(input);
}
