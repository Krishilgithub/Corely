/**
 * Dropbox connector (CON-19, with CON-02 ACLs, CON-05/06 incremental + deletions, CON-10, CON-16 parsers).
 *
 * Indexes the text of every supported file (PDF, Word, Excel, PowerPoint, text/Markdown/CSV/JSON, via
 * modules/sources/parsers) in the connecting person's Dropbox. For Dropbox Business accounts with a team
 * space, the listing is rooted at the team's root namespace (`Dropbox-API-Path-Root`), so team folders
 * and the member's own folder are both included.
 *
 * Sync model (Source.syncCursor, see DropboxCursor):
 *  - Full listing: `files/list_folder` (recursive) + `list_folder/continue`, saved page by page so a big
 *    Dropbox is indexed over several runs. Unchanged files (same `rev`) are not downloaded again. When the
 *    listing ends, documents not seen since it started are removed (works across runs, unlike purgeUnseen).
 *  - Incremental: `list_folder/continue` from the saved cursor. `deleted` entries (path only) remove the
 *    document at that path and everything under it; moves arrive as delete + add. A `reset` error
 *    (cursor no longer valid) or a weekly refresh starts a new full listing, which also refreshes ACLs.
 *  - Webhooks (app/api/webhooks/dropbox) queue an incremental sync for the account that changed.
 *
 * Access (see learning/44-asana-dropbox-box.md):
 *  - a shared link visible to the public → `public`; a team-only link → `source`
 *  - a file in a shared folder → `restricted` to the folder's members (`sharing/list_folder_members`:
 *    users by email + Dropbox account id, invitees by email, groups as `external_group`; the whole-team
 *    group makes it `source`). Files shared on their own use `sharing/list_file_members` (with inherited).
 *  - anything else → `restricted` to the owner (the connecting account).
 */
import { prisma } from "@/lib/db";
import { scopeMetadata } from "@/lib/document-scope";
import type { ConnectorSync, ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { upsertDocument, deleteDocuments, type AccessPrincipal, type DocumentAccessInput } from "@/modules/sources/pipeline";
import {
  checkFileSize,
  extractText,
  fileKind,
  FileTooLargeError,
  maxFileBytes,
  UnsupportedFileError,
} from "@/modules/sources/parsers";
import {
  DROPBOX_OAUTH,
  OutOfTime,
  ProviderHttpError,
  ProviderReconnectError,
  SkipLog,
  errorSummary,
  mergeSourceConfig,
  providerClientForSource,
  readJson,
  syncDeadline,
  type OAuthDeps,
  type ProviderClient,
} from "./asana-dropbox-box-oauth";
import { recordExternalIdentity } from "./asana-dropbox-box-connect";

export const DROPBOX_PROVIDER = "dropbox";
export const DROPBOX_API = "https://api.dropboxapi.com/2";
export const DROPBOX_CONTENT = "https://content.dropboxapi.com/2";
const FULL_RESYNC_MS = 7 * 24 * 3600_000;
const MAX_RETRY_IDS = 200;

export const dropboxDocId = (fileId: string) => `dropbox-${fileId}`;

// ── API types ────────────────────────────────────────────────────────────────

export interface DropboxSharingInfo {
  read_only?: boolean;
  parent_shared_folder_id?: string;
  shared_folder_id?: string;
}

export interface DropboxEntry {
  ".tag": "file" | "folder" | "deleted";
  id?: string;
  name: string;
  path_lower?: string;
  path_display?: string;
  rev?: string;
  size?: number;
  server_modified?: string;
  client_modified?: string;
  content_hash?: string;
  is_downloadable?: boolean;
  sharing_info?: DropboxSharingInfo;
  has_explicit_shared_members?: boolean;
}

interface ListFolderResult {
  entries: DropboxEntry[];
  cursor: string;
  has_more: boolean;
}

export interface DropboxAccount {
  account_id: string;
  email?: string;
  name?: { display_name?: string };
  root_info?: { ".tag"?: string; root_namespace_id?: string; home_namespace_id?: string };
  team?: { id?: string; name?: string } | null;
}

export interface DropboxMembers {
  users?: Array<{ user?: { account_id?: string; email?: string } }>;
  groups?: Array<{ group?: { group_id?: string; group_type?: { ".tag"?: string } | string; group_management_type?: { ".tag"?: string } } }>;
  invitees?: Array<{ invitee?: { ".tag"?: string; email?: string } }>;
  cursor?: string;
}

export interface DropboxSharedLink {
  ".tag"?: string;
  id?: string;
  path_lower?: string;
  link_permissions?: {
    resolved_visibility?: { ".tag"?: string };
    effective_audience?: { ".tag"?: string };
  };
}

/** Dropbox-API-Arg must be ASCII: escape everything else as \uXXXX. */
export function dropboxApiArg(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-￿]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

export function dropboxPathRoot(rootNamespaceId: string | null | undefined): string | null {
  return rootNamespaceId ? JSON.stringify({ ".tag": "root", root: rootNamespaceId }) : null;
}

/** The namespace to list from: the team space root for team accounts that have one, else none. */
export function teamRootOf(account: DropboxAccount): string | null {
  const info = account.root_info;
  if (info?.[".tag"] === "team" && info.root_namespace_id && info.root_namespace_id !== info.home_namespace_id) return info.root_namespace_id;
  return null;
}

/** The `.tag` of a Dropbox error body (e.g. "reset", "path"). */
export function dropboxErrorTag(body: unknown): string | null {
  const b = body as { error?: { ".tag"?: string } | string; error_summary?: string } | null;
  if (b && typeof b.error === "object" && b.error?.[".tag"]) return b.error[".tag"]!;
  if (b && typeof b.error_summary === "string") return b.error_summary.split("/")[0] || null;
  return null;
}

export interface DropboxApi {
  rpc<T>(route: string, arg: unknown): Promise<T>;
  /** RPC that returns the error body instead of throwing for 409 (endpoint-specific errors). */
  rpcOr409<T>(route: string, arg: unknown): Promise<{ ok: true; value: T } | { ok: false; tag: string | null; body: unknown }>;
  download(fileId: string): Promise<{ ok: true; data: Buffer } | { ok: false; tag: string | null }>;
}

export function dropboxApi(client: ProviderClient, rootNamespaceId: string | null): DropboxApi {
  const headers = (extra: Record<string, string> = {}) => {
    const h: Record<string, string> = { ...extra };
    const root = dropboxPathRoot(rootNamespaceId);
    if (root) h["Dropbox-API-Path-Root"] = root;
    return h;
  };
  const call = (route: string, arg: unknown) =>
    client.fetch(`${DROPBOX_API}/${route}`, {
      method: "POST",
      headers: headers({ "Content-Type": "application/json" }),
      body: arg === null ? "null" : JSON.stringify(arg),
    });
  return {
    async rpc<T>(route: string, arg: unknown): Promise<T> {
      const res = await call(route, arg);
      const body = await readJson(res);
      if (!res.ok) throw new ProviderHttpError(`Dropbox ${route} HTTP ${res.status}${errorSummary(body) ? `: ${errorSummary(body)}` : ""}`, res.status, body);
      return body as T;
    },
    async rpcOr409<T>(route: string, arg: unknown) {
      const res = await call(route, arg);
      const body = await readJson(res);
      if (res.status === 409) return { ok: false as const, tag: dropboxErrorTag(body), body };
      if (!res.ok) throw new ProviderHttpError(`Dropbox ${route} HTTP ${res.status}${errorSummary(body) ? `: ${errorSummary(body)}` : ""}`, res.status, body);
      return { ok: true as const, value: body as T };
    },
    async download(fileId: string) {
      const res = await client.fetch(`${DROPBOX_CONTENT}/files/download`, {
        method: "POST",
        headers: headers({ "Dropbox-API-Arg": dropboxApiArg({ path: fileId }) }),
      });
      if (res.status === 409) return { ok: false as const, tag: dropboxErrorTag(await readJson(res)) };
      if (!res.ok) {
        const body = await readJson(res);
        throw new ProviderHttpError(`Dropbox download HTTP ${res.status}`, res.status, body);
      }
      return { ok: true as const, data: Buffer.from(await res.arrayBuffer()) };
    },
  };
}

// ── Access ───────────────────────────────────────────────────────────────────

export type LinkAudience = "public" | "team" | null;

/** Which items have a link that opens them for the public or the team (folder links cover their contents). */
export class LinkIndex {
  private byId = new Map<string, LinkAudience>();
  private byPath: Array<{ path: string; audience: Exclude<LinkAudience, null> }> = [];

  add(link: DropboxSharedLink) {
    const tag = link.link_permissions?.effective_audience?.[".tag"] ?? link.link_permissions?.resolved_visibility?.[".tag"];
    const audience: LinkAudience = tag === "public" ? "public" : tag === "team" || tag === "team_only" ? "team" : null;
    if (!audience) return;
    if (link.id) this.byId.set(link.id, stronger(this.byId.get(link.id) ?? null, audience));
    if (link.path_lower) this.byPath.push({ path: link.path_lower, audience });
  }

  audienceFor(fileId: string | undefined, pathLower: string | undefined): LinkAudience {
    let best: LinkAudience = fileId ? this.byId.get(fileId) ?? null : null;
    if (pathLower) {
      for (const l of this.byPath) {
        if (pathLower === l.path || pathLower.startsWith(`${l.path}/`)) best = stronger(best, l.audience);
      }
    }
    return best;
  }
}

function stronger(a: LinkAudience, b: LinkAudience): LinkAudience {
  if (a === "public" || b === "public") return "public";
  return a ?? b;
}

export interface MemberAccess {
  /** The whole team can open it (team-wide group). */
  everyone: boolean;
  principals: AccessPrincipal[];
}

export function dropboxMemberPrincipals(members: DropboxMembers): MemberAccess {
  const principals: AccessPrincipal[] = [];
  let everyone = false;
  for (const u of members.users ?? []) {
    if (u.user?.email) principals.push({ type: "email", id: u.user.email.toLowerCase() });
    if (u.user?.account_id) principals.push({ type: "external_user", provider: DROPBOX_PROVIDER, id: u.user.account_id });
  }
  for (const i of members.invitees ?? []) if (i.invitee?.email) principals.push({ type: "email", id: i.invitee.email.toLowerCase() });
  for (const g of members.groups ?? []) {
    const group = g.group;
    if (!group?.group_id) continue;
    const type = typeof group.group_type === "string" ? group.group_type : group.group_type?.[".tag"];
    // The team-wide group ("Everyone at <team>") means anyone in the team.
    if (type === "team" || group.group_management_type?.[".tag"] === "system_managed") everyone = true;
    else principals.push({ type: "external_group", provider: DROPBOX_PROVIDER, id: group.group_id });
  }
  return { everyone, principals };
}

export function dropboxAccess(input: { link: LinkAudience; members: MemberAccess | null; owner: AccessPrincipal[] }): DocumentAccessInput {
  if (input.link === "public") return { mode: "public" };
  if (input.link === "team" || input.members?.everyone) return { mode: "source" };
  const seen = new Map<string, AccessPrincipal>();
  for (const p of [...input.owner, ...(input.members?.principals ?? [])]) seen.set(`${p.type}:${p.provider ?? ""}:${p.id}`, p);
  return { mode: "restricted", principals: [...seen.values()] };
}

// ── Cursor ───────────────────────────────────────────────────────────────────

export interface DropboxCursor {
  version: 1;
  /** list_folder cursor for incremental runs (after a full listing finished). */
  cursor?: string;
  /** A full listing in progress. `startedAt` = start of the run that began it. */
  listing?: { startedAt: string; cursor?: string };
  fullAt?: string;
  /** Team space root the cursors belong to (null = the personal root). */
  root?: string | null;
  /** File ids whose download failed: tried again next run. */
  retry?: string[];
}

export function readDropboxCursor(value: unknown): DropboxCursor {
  const v = value as Partial<DropboxCursor> | null;
  return v && v.version === 1 ? ({ ...v } as DropboxCursor) : { version: 1 };
}

export interface DropboxSyncHint {
  provider: "dropbox";
}

// ── Sync ─────────────────────────────────────────────────────────────────────

export interface DropboxSyncDeps extends OAuthDeps {
  budgetMs?: number;
  continueLater?: (source: { id: string; workspaceId: string }) => Promise<void>;
}

interface StoredDoc {
  id: string;
  rawContent: string | null;
  indexStatus: string;
  metadata: Record<string, unknown>;
}

class SkipFile extends Error {}

export const syncDropbox: ConnectorSync = (sourceId, ctx) => runDropboxSync(sourceId, ctx);

export async function runDropboxSync(sourceId: string, ctx: ConnectorSyncContext, deps: DropboxSyncDeps = {}): Promise<ConnectorSyncResult | void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, userId: true, config: true, syncCursor: true },
  });
  if (!source) return;
  const { runId } = ctx;
  const client = await providerClientForSource(DROPBOX_OAUTH, source.id, deps);
  const checkTime = syncDeadline(deps.budgetMs, deps.now);
  const skips = new SkipLog();
  const cursor = readDropboxCursor(source.syncCursor);
  const saveCursor = async () => {
    await prisma.source.updateMany({ where: { id: source.id }, data: { syncCursor: cursor as object } });
  };

  // Who connected, and whether they have a team space.
  const account = await dropboxApi(client, null).rpc<DropboxAccount>("users/get_current_account", null);
  await recordExternalIdentity(DROPBOX_PROVIDER, source.userId, account.account_id, account.email);
  const config = (source.config ?? {}) as Record<string, unknown>;
  const root = teamRootOf(account);
  if (config.dropboxAccountId !== account.account_id || (config.dropboxTeamRoot ?? null) !== root) {
    await mergeSourceConfig(source.id, { dropboxAccountId: account.account_id, dropboxEmail: account.email?.toLowerCase() ?? null, dropboxTeamRoot: root });
  }
  const api = dropboxApi(client, root);
  const owner: AccessPrincipal[] = [{ type: "external_user", provider: DROPBOX_PROVIDER, id: account.account_id }];
  if (account.email) owner.push({ type: "email", id: account.email.toLowerCase() });

  // Shared links (one listing per run): public / team links and what they cover.
  const links = new LinkIndex();
  try {
    let page = await api.rpc<{ links: DropboxSharedLink[]; has_more: boolean; cursor?: string }>("sharing/list_shared_links", {});
    for (;;) {
      for (const l of page.links ?? []) links.add(l);
      if (!page.has_more || !page.cursor) break;
      page = await api.rpc("sharing/list_shared_links", { cursor: page.cursor });
    }
  } catch (err) {
    if (err instanceof ProviderHttpError && (err.status === 401 || err.status === 403)) throw err;
    // Without the link list nothing is marked public: narrower, never wider.
    console.warn("[Dropbox] Shared links unavailable:", err instanceof Error ? err.message : err);
  }

  // Members per shared folder, cached for the run.
  const folderMembers = new Map<string, Promise<MemberAccess | null>>();
  const listMembers = async (route: "sharing/list_folder_members" | "sharing/list_file_members", arg: Record<string, unknown>): Promise<MemberAccess | null> => {
    const all: DropboxMembers = { users: [], groups: [], invitees: [] };
    const first = await api.rpcOr409<DropboxMembers>(route, { ...arg, limit: 300 });
    if (!first.ok) return null;
    let page: DropboxMembers = first.value;
    for (let i = 0; i < 100; i++) {
      all.users!.push(...(page.users ?? []));
      all.groups!.push(...(page.groups ?? []));
      all.invitees!.push(...(page.invitees ?? []));
      if (!page.cursor) break;
      page = await api.rpc<DropboxMembers>(`${route}/continue`, { cursor: page.cursor });
    }
    return dropboxMemberPrincipals(all);
  };
  const membersOfFolder = (sharedFolderId: string) => {
    let pending = folderMembers.get(sharedFolderId);
    if (!pending) {
      pending = listMembers("sharing/list_folder_members", { shared_folder_id: sharedFolderId });
      folderMembers.set(sharedFolderId, pending);
    }
    return pending;
  };
  const accessFor = async (file: { id?: string; pathLower?: string; sharedFolderId?: string | null; explicitMembers?: boolean }) => {
    const link = links.audienceFor(file.id, file.pathLower);
    if (link) return dropboxAccess({ link, members: null, owner });
    let members: MemberAccess | null = null;
    if (file.explicitMembers && file.id) members = await listMembers("sharing/list_file_members", { file: file.id, include_inherited: true });
    if (!members && file.sharedFolderId) members = await membersOfFolder(file.sharedFolderId);
    // A shared folder whose members we may not list: owner only (fail closed).
    return dropboxAccess({ link: null, members, owner });
  };

  // What we hold, by id and by path.
  const stored = new Map<string, StoredDoc>();
  for (const d of await prisma.document.findMany({
    where: { sourceId: source.id },
    select: { id: true, externalId: true, rawContent: true, indexStatus: true, metadata: true },
  })) {
    stored.set(d.externalId, { id: d.id, rawContent: d.rawContent, indexStatus: d.indexStatus, metadata: (d.metadata ?? {}) as Record<string, unknown> });
  }
  const pathOf = (d: StoredDoc) => (typeof d.metadata.pathLower === "string" ? d.metadata.pathLower : null);
  const failedIds = new Set<string>();

  const removeExternal = async (externalIds: string[]) => {
    const present = externalIds.filter(id => stored.has(id));
    if (!present.length) return;
    await deleteDocuments({ runId, sourceId: source.id, externalIds: present });
    for (const id of present) stored.delete(id);
  };

  const removePath = async (pathLower: string, keep: Set<string>) => {
    const ids = [...stored.entries()]
      .filter(([id, d]) => {
        if (keep.has(id)) return false;
        const p = pathOf(d);
        return p !== null && (p === pathLower || p.startsWith(`${pathLower}/`));
      })
      .map(([id]) => id);
    await removeExternal(ids);
  };

  const indexFile = async (entry: DropboxEntry): Promise<void> => {
    const fileId = entry.id!;
    const externalId = dropboxDocId(fileId);
    const prev = stored.get(externalId);
    const kind = fileKind({ fileName: entry.name });
    if (!kind || entry.is_downloadable === false) return removeExternal([externalId]); // unsupported: not worth a note
    try {
      checkFileSize(entry.size, maxFileBytes());
      const meta = {
        pathLower: entry.path_lower,
        sharedFolderId: entry.sharing_info?.parent_shared_folder_id ?? null,
        explicitMembers: Boolean(entry.has_explicit_shared_members),
      };
      const access = await accessFor({ id: fileId, ...meta });
      const unchanged = prev?.indexStatus === "indexed" && !!prev.rawContent && prev.metadata.rev === entry.rev;
      let content: string;
      if (unchanged) content = prev!.rawContent!;
      else {
        const got = await api.download(fileId);
        if (!got.ok) {
          if (got.tag === "path") return removeExternal([externalId]); // gone meanwhile
          throw new Error(`download refused (${got.tag ?? "unknown"})`);
        }
        try {
          content = await extractText({ data: got.data, fileName: entry.name });
        } catch (err) {
          if (err instanceof FileTooLargeError || err instanceof UnsupportedFileError) throw err;
          throw new SkipFile("could not be read (damaged or password-protected)");
        }
      }
      if (!content.trim()) throw new SkipFile("had no readable text");
      const folder = entry.path_display ? entry.path_display.slice(0, entry.path_display.lastIndexOf("/")) || "/" : null;
      const result = await upsertDocument({
        runId,
        sourceId: source.id,
        externalId,
        title: entry.name,
        url: entry.path_display ? `https://www.dropbox.com/preview${encodeURI(entry.path_display)}` : null,
        fileType: kind,
        content,
        sourceUpdatedAt: entry.server_modified ? new Date(entry.server_modified) : null,
        access,
        metadata: {
          ...scopeMetadata(DROPBOX_PROVIDER, folder ? [{ type: "folder", id: folder.toLowerCase(), name: folder }] : []),
          source_type: DROPBOX_PROVIDER,
          document_title: entry.name,
          ...meta,
          pathDisplay: entry.path_display ?? null,
          rev: entry.rev ?? null,
          size: entry.size ?? null,
        },
      });
      if (result.status === "excluded") stored.delete(externalId);
      else stored.set(externalId, { id: result.documentId, rawContent: content, indexStatus: result.status === "failed" ? "failed" : "indexed", metadata: { ...meta, rev: entry.rev } });
      failedIds.delete(fileId);
    } catch (err) {
      if (err instanceof OutOfTime || err instanceof ProviderReconnectError) throw err;
      if (err instanceof SkipFile) {
        skips.note(err.message);
        return removeExternal([externalId]);
      }
      if (err instanceof FileTooLargeError) {
        skips.note(`larger than the ${Math.round(err.limit / (1024 * 1024))} MB limit`);
        return removeExternal([externalId]);
      }
      if (err instanceof UnsupportedFileError) return removeExternal([externalId]);
      console.warn(`[Dropbox] File ${fileId} failed: ${err instanceof Error ? err.message : err}`);
      skips.failures++;
      failedIds.add(fileId);
      // Keep the previous copy searchable (and seen, so the end-of-listing clean-up keeps it).
      if (prev?.rawContent) {
        await upsertDocument({ runId, sourceId: source.id, externalId, title: entry.name, content: prev.rawContent, metadata: prev.metadata, sourceUpdatedAt: entry.server_modified ? new Date(entry.server_modified) : null });
      }
    }
  };

  /**
   * Deletions are applied after the page's files, and never to a file the page just wrote: a move
   * arrives as "deleted <old path>" + the file at its new path, and the stored copy is reused.
   */
  const processEntries = async (entries: DropboxEntry[], incremental: boolean) => {
    const deletedPaths: string[] = [];
    const written = new Set<string>();
    for (const entry of entries) {
      checkTime();
      if (entry[".tag"] === "deleted") {
        if (incremental && entry.path_lower) deletedPaths.push(entry.path_lower);
      } else if (entry[".tag"] === "file" && entry.id) {
        await indexFile(entry);
        written.add(dropboxDocId(entry.id));
      }
    }
    for (const path of deletedPaths) await removePath(path, written);
  };

  const runStartedAt = (await prisma.syncRun.findUnique({ where: { id: runId }, select: { startedAt: true } }))?.startedAt ?? new Date();
  let paused = false;
  try {
    if ((cursor.root ?? null) !== root) {
      // The account joined or left a team space: cursors belong to the old root.
      delete cursor.cursor;
      delete cursor.listing;
      cursor.root = root;
    }

    // Retry files whose download failed last time.
    for (const fileId of cursor.retry ?? []) {
      checkTime();
      const got = await api.rpcOr409<DropboxEntry>("files/get_metadata", { path: fileId });
      if (!got.ok) await removeExternal([dropboxDocId(fileId)]);
      else if (got.value[".tag"] === "file") await indexFile(got.value);
    }
    cursor.retry = [];

    // Incremental from the saved cursor, unless a full listing is due.
    const fullDue = !cursor.cursor || !!cursor.listing || !cursor.fullAt || Date.now() - Date.parse(cursor.fullAt) > FULL_RESYNC_MS;
    if (!fullDue) {
      for (;;) {
        checkTime();
        const page = await api.rpcOr409<ListFolderResult>("files/list_folder/continue", { cursor: cursor.cursor });
        if (!page.ok) {
          if (page.tag !== "reset") throw new Error(`Dropbox list_folder/continue failed (${page.tag ?? "unknown"})`);
          delete cursor.cursor; // Dropbox asks for a new full listing
          break;
        }
        await processEntries(page.value.entries, true);
        cursor.cursor = page.value.cursor;
        await saveCursor();
        if (!page.value.has_more) break;
      }
    }

    if (!cursor.cursor || cursor.listing || fullDue) {
      cursor.listing ??= { startedAt: runStartedAt.toISOString() };
      const listing = cursor.listing;
      let page: ListFolderResult = listing.cursor
        ? await api.rpc<ListFolderResult>("files/list_folder/continue", { cursor: listing.cursor })
        : await api.rpc<ListFolderResult>("files/list_folder", {
            path: "",
            recursive: true,
            include_deleted: false,
            include_has_explicit_shared_members: true,
            include_mounted_folders: true,
            include_non_downloadable_files: false,
            limit: 2000,
          });
      for (;;) {
        await processEntries(page.entries, false);
        listing.cursor = page.cursor;
        await saveCursor();
        if (!page.has_more) break;
        checkTime();
        page = await api.rpc<ListFolderResult>("files/list_folder/continue", { cursor: page.cursor });
      }
      // Everything not seen since the listing began is gone (or no longer indexable).
      const stale = await prisma.document.findMany({
        where: { sourceId: source.id, OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: new Date(listing.startedAt) } }] },
        select: { externalId: true },
      });
      await deleteDocuments({ runId, sourceId: source.id, externalIds: stale.map(d => d.externalId).filter(id => !failedIds.has(id.slice("dropbox-".length))) });
      cursor.cursor = page.cursor;
      cursor.fullAt = new Date().toISOString();
      delete cursor.listing;
    }
    cursor.retry = [...failedIds].slice(0, MAX_RETRY_IDS);
    await saveCursor();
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
      console.error("[Dropbox] Could not queue the continuation:", err instanceof Error ? err.message : err)
    );
    return { status: "partial", error: "Still indexing Dropbox: this run stopped at its time limit and the sync continues automatically." };
  }
  return skips.summary();
}

async function defaultContinueLater(source: { id: string; workspaceId: string }) {
  const { scheduleWorkFilesContinuation } = await import("@/lib/jobs/register/work-files");
  await scheduleWorkFilesContinuation(source);
}
