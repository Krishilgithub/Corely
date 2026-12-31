/**
 * Confluence Cloud connector (CON-19, with CON-02/05/06/10/13/16 on the shared pipeline).
 *
 * Indexes, for every space the connecting person can see: one document per space (name, key,
 * description), every page and blog post (storage format → text with headings, its breadcrumb and
 * its footer comments), and PDF/Office/text attachments (modules/sources/parsers). A page's version
 * time is its sourceUpdatedAt. Calls go through atlassian-client.ts (rotating refresh tokens,
 * retries, 429 handling).
 *
 * Sync model (Source.syncCursor, see ConfluenceCursor):
 *  - CQL search (GET /wiki/rest/api/content/search, cursor paging via _links.next):
 *    `type IN (page, blogpost, comment, attachment) AND lastmodified >= "<cursor>" ORDER BY lastmodified ASC`.
 *    CQL dates are minute-precision in the person's time zone (queryDate). The cursor advances after
 *    every page, so a run that hits its time budget resumes; first run = backfill.
 *  - Pages/posts whose version number matches the stored document are skipped. A changed comment
 *    re-indexes its page. Trashed/archived content is removed when seen.
 *  - Deletions: webhook hints re-fetch the item (gone → removed); a daily reconcile lists every live
 *    page, post and attachment id (CQL) and removes the rest, plus spaces that disappeared. The same
 *    pass re-checks each page's access, since restriction changes do not bump a page's version.
 *
 * Access (atlassian-acl.ts): space "read" permission (GET /wiki/api/v2/spaces/{id}/permissions) is
 * the first layer (company-wide → none); each ancestor's and the page's own view restrictions
 * (GET /wiki/rest/api/content/{id}/restriction/byOperation/read) are further layers; the layers
 * intersect. No restricted layer → `source`. Attachments and comments follow their page. Spaces
 * whose permissions cannot be read are indexed owner-only and the run reports why.
 */
import { prisma } from "@/lib/db";
import { scopeMetadata } from "@/lib/document-scope";
import { HttpError } from "@/lib/retry";
import type { ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { upsertDocument, deleteDocuments, applyDocumentAccess, type DocumentAccessInput } from "@/modules/sources/pipeline";
import { checkFileSize, extractText, fileKind, FileTooLargeError, UnsupportedFileError } from "@/modules/sources/parsers";
import {
  atlassianClientForSource,
  readAtlassianConfig,
  queryDate,
  OutOfTime,
  type AtlassianClient,
  type AtlassianDeps,
} from "./atlassian-client";
import {
  GroupMembers,
  readersOf,
  isWide,
  combineLayers,
  ownerOnly,
  accessFingerprint,
  recordAtlassianIdentity,
  maxAclUsers,
  isPerson,
  type AtlassianUser,
  type ReaderSet,
} from "./atlassian-acl";
import { storageToText } from "./atlassian-text";

export const CONFLUENCE_PROVIDER = "confluence";
const RECONCILE_EVERY_MS = 24 * 3600_000;
const DEFAULT_BUDGET_MS = 200_000;
const SEARCH_LIMIT = 25;
const CONTENT_EXPAND = [
  "body.storage",
  "version",
  "space",
  "ancestors",
  "container",
  "history",
  "extensions",
  "restrictions.read.restrictions.user",
  "restrictions.read.restrictions.group",
].join(",");
const ACL_EXPAND = ["version", "space", "ancestors", "restrictions.read.restrictions.user", "restrictions.read.restrictions.group"].join(",");

export const confluenceContentId = (type: string, id: string | number) => `confluence-${type === "blogpost" ? "blogpost" : "page"}-${id}`;
export const confluenceAttachmentId = (id: string | number) => `confluence-attachment-${id}`;
export const confluenceSpaceId = (id: string | number) => `confluence-space-${id}`;

// ── State ────────────────────────────────────────────────────────────────────

export interface ConfluenceCursor {
  version: 1;
  since?: string;
  reconciledAt?: string;
  /** A first full backfill in progress (it doubles as a reconcile once it completes). */
  backfillStartedAt?: string;
  /** A reconcile in progress: the spaces already checked. */
  reconcile?: { startedAt: string; done: string[] };
  /** Reader-set fingerprint per space id: a change forces the access re-check. */
  spaceAcl?: Record<string, string>;
}

export function readConfluenceCursor(value: unknown): ConfluenceCursor {
  const v = value as Partial<ConfluenceCursor> | null;
  if (v && v.version === 1) return { ...v, spaceAcl: { ...(v.spaceAcl ?? {}) } } as ConfluenceCursor;
  return { version: 1 };
}

export interface ConfluenceSyncHint {
  provider: "confluence";
  /** Page/blog post ids to re-fetch (gone → removed), with their attachments. */
  contentIds?: string[];
  /** Space created/changed/removed: reconcile. */
  spaces?: boolean;
}

export function readConfluenceHint(value: unknown): ConfluenceSyncHint | null {
  const v = value as Partial<ConfluenceSyncHint> | null;
  return v && v.provider === "confluence" ? (v as ConfluenceSyncHint) : null;
}

export interface ConfluenceSyncDeps extends AtlassianDeps {
  budgetMs?: number;
  continueLater?: (source: { id: string; workspaceId: string }) => Promise<void>;
}

// ── API shapes ───────────────────────────────────────────────────────────────

interface ConfUser {
  accountId?: string;
  email?: string | null;
  displayName?: string | null;
  publicName?: string | null;
  accountType?: string;
}

interface RestrictionLists {
  user?: { results?: ConfUser[]; size?: number };
  group?: { results?: Array<{ id?: string; name?: string }>; size?: number };
}

export interface ConfluenceContent {
  id: string;
  type: string;
  status?: string;
  title: string;
  space?: { id?: number | string; key?: string; name?: string };
  version?: { number?: number; when?: string; by?: ConfUser };
  history?: { createdBy?: ConfUser; createdDate?: string };
  body?: { storage?: { value?: string } };
  ancestors?: Array<{ id: string; title?: string; type?: string }>;
  container?: { id?: string | number; type?: string; title?: string; _links?: { webui?: string } };
  extensions?: { mediaType?: string; fileSize?: number };
  restrictions?: { read?: { restrictions?: RestrictionLists } };
  _links?: { webui?: string; download?: string };
}

interface SearchResult {
  results?: ConfluenceContent[];
  _links?: { next?: string; base?: string };
}

interface Space {
  id: string;
  key: string;
  name: string;
  type?: string;
  status?: string;
  description?: { plain?: { value?: string } } | null;
  _links?: { webui?: string };
}

interface V2Page<T> {
  results?: T[];
  _links?: { next?: string };
}

interface FooterComment {
  id: string;
  status?: string;
  version?: { createdAt?: string; authorId?: string };
  body?: { storage?: { value?: string } };
}

interface V2Attachment {
  id: string;
  title?: string;
  status?: string;
  mediaType?: string;
  fileSize?: number;
  version?: { number?: number; createdAt?: string };
  webuiLink?: string;
  pageId?: string;
  blogPostId?: string;
}

/** An attachment as either API returns it. */
export interface AttachmentItem {
  id: string;
  title: string;
  mediaType?: string;
  fileSize?: number;
  versionNumber?: number;
  when?: string;
  containerId: string;
  containerType: "page" | "blogpost";
  spaceId?: string;
  webui?: string;
}

// ── Text ─────────────────────────────────────────────────────────────────────

const day = (v?: string | null) => (v ? v.slice(0, 10) : "");

export function confluencePageText(
  c: ConfluenceContent,
  comments: Array<{ author: string; when?: string; text: string }>,
): string {
  const path = (c.ancestors ?? []).map(a => a.title).filter(Boolean).join(" › ");
  const by = c.version?.by?.displayName ?? c.version?.by?.publicName;
  const body = storageToText(c.body?.storage?.value);
  const commentLines = comments
    .filter(x => x.text)
    .sort((a, b) => (a.when ?? "").localeCompare(b.when ?? ""))
    .map(x => `[${day(x.when)}] ${x.author}: ${x.text}`);
  return [
    `${c.type === "blogpost" ? "Blog post" : "Page"}: ${c.title}`,
    c.space ? `Space: ${c.space.name ?? c.space.key} (${c.space.key})` : null,
    path ? `Path: ${path}` : null,
    c.history?.createdBy?.displayName ? `Created by: ${c.history.createdBy.displayName} on ${day(c.history.createdDate)}` : null,
    `Last updated: ${day(c.version?.when)}${by ? ` by ${by}` : ""}${c.version?.number ? ` (version ${c.version.number})` : ""}`,
    "",
    body || "This page has no text.",
    "",
    commentLines.length ? `Comments (${commentLines.length}):\n${commentLines.join("\n")}` : null,
  ]
    .filter(l => l !== null)
    .join("\n")
    .trim();
}

// ── Access ───────────────────────────────────────────────────────────────────

export async function confluenceGroupMembers(client: AtlassianClient, groupId: string, max: number): Promise<AtlassianUser[] | null> {
  const out: AtlassianUser[] = [];
  for (let start = 0; ; ) {
    const page = await client.json<{ results?: ConfUser[]; size?: number; totalSize?: number; _links?: { next?: string } }>(
      `/wiki/rest/api/group/${encodeURIComponent(groupId)}/membersByGroupId`,
      { query: { start, limit: 200, shouldReturnTotalSize: true } }
    );
    if ((page.totalSize ?? 0) > max) return null;
    const results = page.results ?? [];
    for (const u of results) if (isPerson(u as AtlassianUser)) out.push({ accountId: u.accountId!, email: u.email ?? null, displayName: u.displayName, accountType: u.accountType });
    if (out.length > max) return null;
    if (!page._links?.next || results.length === 0) break;
    start += results.length;
  }
  return out;
}

/** The users and group ids in a restriction list (expand or restriction endpoint). */
export function restrictionPrincipals(lists: RestrictionLists | undefined): { users: ConfUser[]; groupIds: string[] } {
  const users = (lists?.user?.results ?? []).filter(u => u.accountId);
  const groupIds = (lists?.group?.results ?? []).map(g => g.id ?? "").filter(Boolean);
  return { users, groupIds };
}

/** Read restrictions are complete in the expand only when every list fit in it. */
function expandIsComplete(lists: RestrictionLists | undefined): boolean {
  const u = lists?.user;
  const g = lists?.group;
  return (!u?.size || (u.results?.length ?? 0) >= u.size) && (!g?.size || (g.results?.length ?? 0) >= g.size);
}

type SpaceLayer = { readers: ReaderSet | null; error?: string };

export class ConfluenceAccess {
  private spaces = new Map<string, Promise<SpaceLayer>>();
  private restrictions = new Map<string, Promise<ReaderSet | null>>();
  readonly warnings = new Set<string>();
  readonly groups: GroupMembers;

  constructor(private client: AtlassianClient, private ownerAccountId: string | null, private max = maxAclUsers()) {
    this.groups = new GroupMembers((groupId, limit) => confluenceGroupMembers(client, groupId, limit), max);
  }

  /** Space readers; null = company-wide (no layer). Unreadable permissions → error (owner-only). */
  space(spaceId: string, spaceKey?: string): Promise<SpaceLayer> {
    let pending = this.spaces.get(spaceId);
    if (!pending) {
      pending = (async (): Promise<SpaceLayer> => {
        const users: AtlassianUser[] = [];
        const groupIds: string[] = [];
        let path: string | undefined = `/wiki/api/v2/spaces/${encodeURIComponent(spaceId)}/permissions`;
        let query: Record<string, string | number> | undefined = { limit: 250 };
        let anonymous = false;
        while (path) {
          const page: V2Page<{ principal?: { type?: string; id?: string }; operation?: { key?: string; targetType?: string } }> = await this.client.json(path, { query });
          for (const p of page.results ?? []) {
            if (p.operation?.key !== "read" || (p.operation.targetType && p.operation.targetType !== "space")) continue;
            const type = (p.principal?.type ?? "").toLowerCase();
            if (type === "user" && p.principal?.id) users.push({ accountId: p.principal.id });
            else if (type === "group" && p.principal?.id) groupIds.push(p.principal.id);
            else if (type === "anonymous") anonymous = true;
            // Other principal kinds (roles/access classes) are ignored: that can only narrow access.
          }
          path = page._links?.next;
          query = undefined;
        }
        if (anonymous) return { readers: null };
        const readers = await readersOf({ users, groupIds }, this.groups);
        return { readers: isWide(readers, this.max) ? null : readers };
      })().catch(err => {
        if (!(err instanceof HttpError) || err.status >= 500 || err.status === 429) throw err;
        const error = `Noviant couldn't read the permissions of Confluence space ${spaceKey ?? spaceId}; its pages are visible only to you in Noviant until it can (reconnect Confluence to grant read:space.permission:confluence).`;
        this.warnings.add(error);
        return { readers: null, error };
      });
      this.spaces.set(spaceId, pending);
    }
    return pending;
  }

  /** One content item's own view restrictions (null = not restricted). */
  restriction(contentId: string, fromExpand?: RestrictionLists): Promise<ReaderSet | null> {
    let pending = this.restrictions.get(contentId);
    if (!pending) {
      pending = (async () => {
        let lists = fromExpand;
        if (!lists || !expandIsComplete(lists)) {
          const res = await this.client.jsonOrNull<{ restrictions?: RestrictionLists }>(
            `/wiki/rest/api/content/${encodeURIComponent(contentId)}/restriction/byOperation/read`,
            { query: { expand: "restrictions.user,restrictions.group", limit: 200 } }
          );
          lists = res?.restrictions;
        }
        const { users, groupIds } = restrictionPrincipals(lists);
        if (users.length === 0 && groupIds.length === 0) return null;
        return readersOf({ users: users.map(u => ({ accountId: u.accountId!, email: u.email ?? null, accountType: u.accountType })), groupIds }, this.groups);
      })();
      this.restrictions.set(contentId, pending);
    }
    return pending;
  }

  /** Access of a page or blog post: space layer ∩ ancestor restrictions ∩ own restrictions. */
  async forContent(c: ConfluenceContent): Promise<DocumentAccessInput> {
    const layers: ReaderSet[] = [];
    const spaceId = c.space?.id != null ? String(c.space.id) : null;
    if (spaceId) {
      const space = await this.space(spaceId, c.space?.key);
      if (space.error) return ownerOnly(this.ownerAccountId);
      if (space.readers) layers.push(space.readers);
    }
    for (const a of c.ancestors ?? []) {
      const r = await this.restriction(String(a.id));
      if (r) layers.push(r);
    }
    const own = await this.restriction(String(c.id), c.restrictions?.read?.restrictions);
    if (own) layers.push(own);
    return combineLayers(layers, this.ownerAccountId);
  }

  async forSpace(spaceId: string, spaceKey?: string): Promise<DocumentAccessInput> {
    const space = await this.space(spaceId, spaceKey);
    if (space.error) return ownerOnly(this.ownerAccountId);
    return space.readers ? combineLayers([space.readers], this.ownerAccountId) : { mode: "source" };
  }
}

// ── Sync ─────────────────────────────────────────────────────────────────────

export async function syncConfluence(sourceId: string, ctx: ConnectorSyncContext): Promise<ConnectorSyncResult | void> {
  return runConfluenceSync(sourceId, ctx);
}

interface Existing {
  id: string;
  indexStatus: string;
  metadata: unknown;
}

const isContent = (c: ConfluenceContent) => c.type === "page" || c.type === "blogpost";

export function cql(parts: { since?: string; timeZone?: string | null; types: string[]; ids?: string[] }): string {
  const clauses = [`type IN (${parts.types.join(", ")})`];
  if (parts.ids) clauses.push(`id IN (${parts.ids.join(", ")})`);
  if (parts.since !== undefined) clauses.push(`lastmodified >= "${queryDate(parts.since, parts.timeZone)}"`);
  return `${clauses.join(" AND ")} ORDER BY lastmodified ASC`;
}

/** All pages of a CQL content search, one page at a time. */
async function* searchPages(client: AtlassianClient, query: string, expand: string, limit = SEARCH_LIMIT): AsyncGenerator<ConfluenceContent[]> {
  let path: string | undefined = "/wiki/rest/api/content/search";
  let params: Record<string, string | number> | undefined = { cql: query, limit, expand };
  while (path) {
    const page: SearchResult = await client.json<SearchResult>(path, { query: params });
    yield page.results ?? [];
    const next = page._links?.next;
    // _links.next is relative to /wiki and already carries the cql, cursor, limit and expand.
    path = next ? (next.startsWith("/wiki/") ? next : `/wiki${next.startsWith("/") ? "" : "/"}${next}`) : undefined;
    params = undefined;
    if ((page.results ?? []).length === 0) break;
  }
}

async function v2All<T>(client: AtlassianClient, path: string, query: Record<string, string | number>): Promise<T[]> {
  const out: T[] = [];
  let next: string | undefined = path;
  let params: Record<string, string | number> | undefined = query;
  while (next) {
    const page: V2Page<T> | null = await client.jsonOrNull<V2Page<T>>(next, { query: params });
    if (!page) break;
    out.push(...(page.results ?? []));
    next = page._links?.next;
    params = undefined;
  }
  return out;
}

export async function runConfluenceSync(sourceId: string, ctx: ConnectorSyncContext, deps: ConfluenceSyncDeps = {}): Promise<ConnectorSyncResult | void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, userId: true, config: true, syncCursor: true },
  });
  if (!source) return;

  const client = await atlassianClientForSource(source.id, deps);
  const budget = deps.budgetMs ?? (Number(process.env.CONNECTOR_SYNC_BUDGET_MS) || DEFAULT_BUDGET_MS);
  const deadline = Date.now() + budget;
  const checkTime = () => {
    if (Date.now() > deadline) throw new OutOfTime();
  };
  const cursor = readConfluenceCursor(source.syncCursor);
  const hint = readConfluenceHint(ctx.hint);
  const { runId } = ctx;
  const saveCursor = async () => {
    await prisma.source.updateMany({ where: { id: source.id }, data: { syncCursor: cursor as object } });
  };
  const wiki = client.siteUrl ? `${client.siteUrl}/wiki` : "";

  const config = readAtlassianConfig(source.config);
  const me = await client
    .json<{ accountId?: string; email?: string | null; timeZone?: string | null }>("/wiki/rest/api/user/current")
    .catch(() => ({ accountId: config.atlassianAccountId, email: null, timeZone: null }));
  const ownerAccountId = me.accountId || config.atlassianAccountId || null;
  if (me.accountId) await recordAtlassianIdentity(source.userId, me.accountId, me.email);

  const access = new ConfluenceAccess(client, ownerAccountId);
  const existing = new Map<string, Existing>(
    (
      await prisma.document.findMany({
        where: { sourceId: source.id },
        select: { id: true, externalId: true, indexStatus: true, metadata: true },
      })
    ).map(d => [d.externalId, d])
  );
  const versionOf = (externalId: string) => {
    const d = existing.get(externalId);
    return d && d.indexStatus === "indexed" ? (d.metadata as { version?: number } | null)?.version : undefined;
  };
  const remove = async (externalIds: string[]) => {
    const present = externalIds.filter(id => existing.has(id));
    if (present.length === 0) return;
    await deleteDocuments({ runId, sourceId: source.id, externalIds: present });
    for (const id of present) existing.delete(id);
  };
  const removeContent = async (type: string, id: string) => {
    const attachments = [...existing.entries()]
      .filter(([key, d]) => key.startsWith("confluence-attachment-") && (d.metadata as { containerId?: string } | null)?.containerId === String(id))
      .map(([key]) => key);
    await remove([confluenceContentId(type, id), ...attachments]);
  };

  // Author names for comments (v2 returns account ids), cached for the run.
  const names = new Map<string, Promise<string>>();
  const nameOf = (accountId?: string) => {
    if (!accountId) return Promise.resolve("Unknown");
    let pending = names.get(accountId);
    if (!pending) {
      pending = client
        .jsonOrNull<ConfUser>("/wiki/rest/api/user", { query: { accountId } })
        .then(u => u?.displayName ?? u?.publicName ?? "Unknown")
        .catch(() => "Unknown");
      names.set(accountId, pending);
    }
    return pending;
  };

  // ── Spaces ──
  const spaces = await v2All<Space>(client, "/wiki/api/v2/spaces", { limit: 250, status: "current", "description-format": "plain" });
  let forceAclCheck = false;
  const syncSpaces = async () => {
    cursor.spaceAcl ??= {};
    for (const s of spaces) {
      checkTime();
      const a = await access.forSpace(s.id, s.key);
      const key = accessFingerprint(a);
      if (cursor.spaceAcl[s.id] && cursor.spaceAcl[s.id] !== key) forceAclCheck = true;
      cursor.spaceAcl[s.id] = key;
      await upsertDocument({
        runId,
        sourceId: source.id,
        externalId: confluenceSpaceId(s.id),
        title: `Confluence space: ${s.name} (${s.key})`,
        url: wiki && s._links?.webui ? `${wiki}${s._links.webui}` : wiki ? `${wiki}/spaces/${s.key}` : null,
        fileType: "confluence_space",
        content: [`Confluence space: ${s.name} (${s.key})`, s.type ? `Type: ${s.type}` : null, "", s.description?.plain?.value?.trim() || "No description."]
          .filter(l => l !== null)
          .join("\n"),
        access: a,
        metadata: { ...scopeMetadata(CONFLUENCE_PROVIDER, []), spaceId: s.id, spaceKey: s.key },
      });
    }
    await saveCursor();
  };

  /** A parsable attachment whose stored version differs (or `force`). */
  const attachmentNeedsWork = (att: AttachmentItem, force: boolean) =>
    Boolean(fileKind({ mimeType: att.mediaType, fileName: att.title })) &&
    (force || att.versionNumber === undefined || versionOf(confluenceAttachmentId(att.id)) !== att.versionNumber);

  const handleAttachment = async (att: AttachmentItem, containerAccess: DocumentAccessInput, containerTitle: string | undefined, force: boolean) => {
    const externalId = confluenceAttachmentId(att.id);
    if (!attachmentNeedsWork(att, force)) return;
    try {
      checkFileSize(att.fileSize);
      const res = await client.raw(`/wiki/rest/api/content/${encodeURIComponent(att.containerId)}/child/attachment/${encodeURIComponent(att.id)}/download`);
      const data = Buffer.from(await res.arrayBuffer());
      const text = await extractText({ data, mimeType: att.mediaType, fileName: att.title });
      if (!text) return;
      await upsertDocument({
        runId,
        sourceId: source.id,
        externalId,
        title: att.title,
        url: wiki && att.webui ? `${wiki}${att.webui}` : null,
        fileType: fileKind({ mimeType: att.mediaType, fileName: att.title }),
        content: `Attachment: ${att.title}${containerTitle ? `\nOn: ${containerTitle}` : ""}\n\n${text}`,
        sourceUpdatedAt: att.when ? new Date(att.when) : null,
        access: containerAccess,
        metadata: { ...scopeMetadata(CONFLUENCE_PROVIDER, []), containerId: att.containerId, spaceId: att.spaceId ?? null, version: att.versionNumber ?? null },
      });
      existing.set(externalId, { id: "", indexStatus: "indexed", metadata: { containerId: att.containerId, spaceId: att.spaceId, version: att.versionNumber } });
    } catch (err) {
      if (err instanceof UnsupportedFileError || err instanceof FileTooLargeError) return;
      if (err instanceof HttpError && err.status === 404) return;
      throw err;
    }
  };

  const contentAccess = new Map<string, Promise<{ access: DocumentAccessInput; title?: string; type: string } | null>>();
  /** Access of a container page (for attachments), fetched once per run. */
  const containerInfo = (id: string) => {
    let pending = contentAccess.get(id);
    if (!pending) {
      pending = (async () => {
        for await (const page of searchPages(client, `id = ${id}`, ACL_EXPAND, 1)) {
          const c = page[0];
          if (c && isContent(c)) return { access: await access.forContent(c), title: c.title, type: c.type };
          break;
        }
        return null;
      })();
      contentAccess.set(id, pending);
    }
    return pending;
  };

  const handleContent = async (c: ConfluenceContent, force: boolean) => {
    const externalId = confluenceContentId(c.type, c.id);
    if (c.status && c.status !== "current") return removeContent(c.type, c.id);
    if (!force && c.version?.number !== undefined && versionOf(externalId) === c.version.number) return;
    const kind = c.type === "blogpost" ? "blogposts" : "pages";
    const footer = await v2All<FooterComment>(client, `/wiki/api/v2/${kind}/${encodeURIComponent(c.id)}/footer-comments`, { "body-format": "storage", limit: 100 });
    const comments = await Promise.all(
      footer
        .filter(fc => !fc.status || fc.status === "current")
        .map(async fc => ({ author: await nameOf(fc.version?.authorId), when: fc.version?.createdAt, text: storageToText(fc.body?.storage?.value) }))
    );
    const docAccess = await access.forContent(c);
    contentAccess.set(String(c.id), Promise.resolve({ access: docAccess, title: c.title, type: c.type }));
    await upsertDocument({
      runId,
      sourceId: source.id,
      externalId,
      title: c.title,
      url: wiki && c._links?.webui ? `${wiki}${c._links.webui}` : null,
      fileType: c.type === "blogpost" ? "confluence_blogpost" : "confluence_page",
      content: confluencePageText(c, comments),
      sourceUpdatedAt: c.version?.when ? new Date(c.version.when) : null,
      access: docAccess,
      metadata: {
        ...scopeMetadata(CONFLUENCE_PROVIDER, []),
        spaceId: c.space?.id != null ? String(c.space.id) : null,
        spaceKey: c.space?.key ?? null,
        ancestorIds: (c.ancestors ?? []).map(a => String(a.id)),
        version: c.version?.number ?? null,
      },
    });
    existing.set(externalId, { id: "", indexStatus: "indexed", metadata: { version: c.version?.number, spaceId: c.space?.id != null ? String(c.space.id) : null } });
  };

  /** Re-fetch pages/posts by id (webhooks, changed comments); missing ones are gone. */
  const refreshContent = async (ids: string[], withAttachments: boolean) => {
    const numeric = [...new Set(ids.map(String).filter(id => /^\d+$/.test(id)))];
    for (let i = 0; i < numeric.length; i += SEARCH_LIMIT) {
      checkTime();
      const batch = numeric.slice(i, i + SEARCH_LIMIT);
      const found = new Set<string>();
      for await (const page of searchPages(client, cql({ types: ["page", "blogpost"], ids: batch }), CONTENT_EXPAND)) {
        for (const c of page) {
          found.add(String(c.id));
          await handleContent(c, true);
          if (withAttachments && c.status !== "trashed") {
            const kind = c.type === "blogpost" ? "blogposts" : "pages";
            const atts = await v2All<V2Attachment>(client, `/wiki/api/v2/${kind}/${encodeURIComponent(c.id)}/attachments`, { limit: 250 });
            const info = await containerInfo(String(c.id));
            for (const a of atts) {
              if (a.status && a.status !== "current") continue;
              await handleAttachment(
                { id: a.id, title: a.title ?? a.id, mediaType: a.mediaType, fileSize: a.fileSize, versionNumber: a.version?.number, when: a.version?.createdAt, containerId: String(c.id), containerType: c.type === "blogpost" ? "blogpost" : "page", spaceId: c.space?.id != null ? String(c.space.id) : undefined, webui: a.webuiLink },
                info?.access ?? ownerOnly(ownerAccountId),
                c.title,
                false
              );
            }
          }
        }
      }
      for (const id of batch.filter(id => !found.has(id))) {
        await removeContent("page", id);
        await removeContent("blogpost", id);
      }
    }
  };

  let paused = false;
  try {
    await syncSpaces();
    if (hint?.contentIds?.length) await refreshContent(hint.contentIds, true);

    // Incremental pass, oldest change first. A first backfill lists everything, so once it
    // completes it counts as a reconcile.
    if (!cursor.since && !cursor.reconciledAt && !cursor.backfillStartedAt) cursor.backfillStartedAt = new Date().toISOString();
    const dirty = new Set<string>();
    const query = cql({ types: ["page", "blogpost", "comment", "attachment"], since: cursor.since ?? "1970-01-01T00:00:00.000Z", timeZone: me.timeZone });
    for await (const page of searchPages(client, query, CONTENT_EXPAND)) {
      checkTime();
      let max = cursor.since;
      for (const c of page) {
        checkTime();
        if (isContent(c)) await handleContent(c, false);
        else if (c.type === "comment" && c.container?.id != null) dirty.add(String(c.container.id));
        else if (c.type === "attachment" && c.container?.id != null && (c.container.type === "page" || c.container.type === "blogpost")) {
          const att: AttachmentItem = {
            id: c.id,
            title: c.title,
            mediaType: c.extensions?.mediaType,
            fileSize: c.extensions?.fileSize,
            versionNumber: c.version?.number,
            when: c.version?.when,
            containerId: String(c.container.id),
            containerType: c.container.type,
            spaceId: c.space?.id != null ? String(c.space.id) : undefined,
            webui: c._links?.webui,
          };
          // Look the container up only for attachments we will actually index.
          const info = attachmentNeedsWork(att, false) ? await containerInfo(att.containerId) : null;
          if (info) await handleAttachment(att, info.access, info.title, false);
        }
        const when = c.version?.when ? new Date(c.version.when).toISOString() : undefined;
        if (when && (!max || when > max)) max = when;
      }
      cursor.since = max;
      await saveCursor();
    }
    // Pages whose comments changed (already re-indexed pages are skipped by version).
    if (dirty.size) await refreshContent([...dirty], false);
    if (cursor.backfillStartedAt) {
      cursor.reconciledAt = cursor.backfillStartedAt;
      delete cursor.backfillStartedAt;
      await saveCursor();
    }

    // Daily reconcile (or after a space's permissions changed), one space at a time and resumable
    // across runs: live ids + an access re-check (restriction changes don't bump versions).
    const reconcileDue =
      ctx.trigger !== "webhook" &&
      (Boolean(cursor.reconcile) || forceAclCheck || hint?.spaces || !cursor.reconciledAt || Date.now() - Date.parse(cursor.reconciledAt) > RECONCILE_EVERY_MS || ctx.trigger === "manual");
    if (reconcileDue) {
      const rec = (cursor.reconcile ??= { startedAt: new Date().toISOString(), done: [] });
      const storedAccess = await storedAccessFingerprints(source.id);
      const spaceOf = (d: Existing) => (d.metadata as { spaceId?: string | null } | null)?.spaceId ?? null;
      for (const s of spaces) {
        if (rec.done.includes(s.id)) continue;
        const live = new Set<string>();
        const pageAccess = new Map<string, DocumentAccessInput>();
        const inSpace = `space = "${s.key.replace(/["\\]/g, "")}"`;
        for await (const page of searchPages(client, `${inSpace} AND type IN (page, blogpost) ORDER BY created ASC`, ACL_EXPAND, 100)) {
          checkTime();
          for (const c of page) {
            if (c.status && c.status !== "current") continue;
            const externalId = confluenceContentId(c.type, c.id);
            live.add(externalId);
            const doc = existing.get(externalId);
            if (!doc?.id) continue;
            const a = await access.forContent(c);
            pageAccess.set(String(c.id), a);
            if (storedAccess.get(doc.id) !== accessFingerprint(a)) await applyDocumentAccess(prisma, doc.id, a);
          }
        }
        for await (const page of searchPages(client, `${inSpace} AND type = attachment ORDER BY created ASC`, "container", 200)) {
          checkTime();
          for (const c of page) {
            const externalId = confluenceAttachmentId(c.id);
            live.add(externalId);
            const doc = existing.get(externalId);
            const a = c.container?.id != null ? pageAccess.get(String(c.container.id)) : undefined;
            if (doc?.id && a && storedAccess.get(doc.id) !== accessFingerprint(a)) await applyDocumentAccess(prisma, doc.id, a);
          }
        }
        // Documents written in this run (id "") were just seen.
        await remove([...existing].filter(([key, d]) => d.id && !key.startsWith("confluence-space-") && spaceOf(d) === s.id && !live.has(key)).map(([key]) => key));
        rec.done.push(s.id);
        await saveCursor();
      }
      // Spaces that are gone (or no longer visible), with everything in them.
      const spaceIds = new Set(spaces.map(s => s.id));
      await remove(
        [...existing]
          .filter(([key, d]) => d.id && key.startsWith("confluence-") && !spaceIds.has(key.startsWith("confluence-space-") ? key.slice("confluence-space-".length) : spaceOf(d) ?? ""))
          .map(([key]) => key)
      );
      cursor.reconciledAt = rec.startedAt;
      delete cursor.reconcile;
      await saveCursor();
    }
  } catch (err) {
    if (!(err instanceof OutOfTime)) {
      await saveCursor().catch(() => undefined);
      throw err;
    }
    paused = true;
    await saveCursor();
  }

  if (paused) {
    await (deps.continueLater ?? defaultContinueLater)(source).catch(err =>
      console.error("[Confluence] Could not queue the continuation:", err instanceof Error ? err.message : err)
    );
    return { status: "partial", error: "Still indexing Confluence: this run stopped at its time limit and the sync continues automatically." };
  }
  if (access.warnings.size > 0) return { status: "partial", error: [...access.warnings].slice(0, 3).join(" ") };
  return { status: "succeeded" };
}

/** Fingerprint of each document's stored access (same format as accessFingerprint). */
async function storedAccessFingerprints(sourceId: string): Promise<Map<string, string>> {
  const docs = await prisma.document.findMany({
    where: { sourceId },
    select: { id: true, aclMode: true, access: { select: { principalType: true, principalId: true, provider: true } } },
  });
  return new Map(
    docs.map(d => [
      d.id,
      accessFingerprint({
        mode: (d.aclMode as DocumentAccessInput["mode"]) ?? "source",
        principals: d.access.map(a => ({ type: a.principalType as "email", id: a.principalId, provider: a.provider || undefined })),
      }),
    ])
  );
}

async function defaultContinueLater(source: { id: string; workspaceId: string }) {
  const { scheduleAtlassianContinuation } = await import("@/lib/jobs/register/atlassian");
  await scheduleAtlassianContinuation(source);
}
