/**
 * Memory governance for workspace admins (memory:manage): see, correct and delete everything Noviant
 * remembers in the workspace. Used by app/api/admin/memory/**.
 *
 * What an admin sees ("manageable" memories):
 *   - every manual and extracted memory of the workspace, except other people's PRIVATE memories. Those
 *     are only counted ("12 private memories hidden"); only their author can see or delete them (and the
 *     workspace erasure flows remove them with the person).
 *   - memories whose source document the admin can't open (source visibility + the document's own ACL,
 *     lib/document-access.ts) are listed REDACTED: no title, content, topic, tags or document title/link,
 *     only metadata (type, status, connector, dates, confidence). They can be archived, restored or
 *     deleted but not edited, and full-text search never matches their text (it would leak it one
 *     yes/no at a time). memory:manage is a governance right, not a read-everything right.
 *
 * Every correction stamps editedById/editedAt (lib/memory/edits.ts), so automatic re-extraction never
 * overwrites, removes or supersedes it (lib/memory/extract.ts).
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { documentAclWhere, getDocumentAccessContext, type DocumentAccessContext } from "@/lib/document-access";
import { hasPermission, Permissions } from "@/lib/rbac";
import type { AccessUser } from "@/lib/source-access";
import { MEMORY_STATUSES, type MemoryStatus } from "./access";
import { editStamp, withOriginBadge } from "./edits";
import { afterMemorySaved } from "./manual";
import {
  EXTRACTION_CONFIG_KEY,
  EXTRACTION_OFF_DOCS_KEY,
  extractionOffDocuments,
  isMemoryType,
  isSourceExtractionOff,
  MAX_EXTRACTION_OFF_DOCS,
  normalizeTopic,
  memoryTopic,
  visibleBadges,
  withTopic,
} from "./types";

/** Extracted memories below this confidence are "low confidence" in the admin filters. */
export const LOW_CONFIDENCE = 0.7;
/** Most rows one bulk action may touch. */
export const MAX_BULK = 200;

export type AdminUser = AccessUser & { workspaceRole?: { permissions: unknown } | null };

export class MemoryAdminError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404) {
    super(message);
    this.name = "MemoryAdminError";
  }
}

export interface AdminMemoryFilters {
  q?: string;
  sourceId?: string;
  documentId?: string;
  category?: string;
  status?: MemoryStatus | "all";
  origin?: "manual" | "extracted";
  /** A user id; "corely" means extracted by Noviant. */
  author?: string;
  from?: Date;
  to?: Date;
  lowConfidence?: boolean;
  edited?: boolean;
}

// ── Scope ────────────────────────────────────────────────────────────────────

/** Memories an admin may govern: the workspace's, minus other people's private ones. */
export function manageableWhere(workspaceId: string, adminId: string): Prisma.OrgMemoryWhereInput {
  return { workspaceId, OR: [{ visibility: { not: "private" } }, { authorId: adminId }] };
}

/** Memories whose text the admin may read: no source document, or one they can open. */
export function readableWhere(ctx: DocumentAccessContext): Prisma.OrgMemoryWhereInput {
  return { OR: [{ sourceDocumentId: null }, { sourceDocument: documentAclWhere(ctx) }] };
}

const EXTRACTED: Prisma.OrgMemoryWhereInput = { authorId: null, sourceDocumentId: { not: null } };
const MANUAL: Prisma.OrgMemoryWhereInput = { OR: [{ authorId: { not: null } }, { sourceDocumentId: null }] };

export function filterWhere(f: AdminMemoryFilters, ctx: DocumentAccessContext): Prisma.OrgMemoryWhereInput[] {
  const and: Prisma.OrgMemoryWhereInput[] = [];
  if (f.status && f.status !== "all") and.push({ status: f.status });
  if (f.category) and.push({ category: f.category });
  if (f.sourceId) and.push({ sourceDocument: { sourceId: f.sourceId } });
  if (f.documentId) and.push({ sourceDocumentId: f.documentId });
  if (f.origin === "extracted") and.push(EXTRACTED);
  if (f.origin === "manual") and.push(MANUAL);
  if (f.author === "corely") and.push(EXTRACTED);
  else if (f.author) and.push({ authorId: f.author });
  if (f.from) and.push({ createdAt: { gte: f.from } });
  if (f.to) and.push({ createdAt: { lt: f.to } });
  if (f.lowConfidence) and.push({ confidence: { lt: LOW_CONFIDENCE } });
  if (f.edited) and.push({ editedAt: { not: null } });
  if (f.q) {
    const q = f.q.slice(0, 200);
    and.push({
      OR: [
        // Text only where the admin may read it: search must not reveal redacted content.
        {
          AND: [
            readableWhere(ctx),
            {
              OR: [
                { title: { contains: q, mode: "insensitive" } },
                { content: { contains: q, mode: "insensitive" } },
                { sourceDocument: { title: { contains: q, mode: "insensitive" } } },
              ],
            },
          ],
        },
        { sourceName: { contains: q, mode: "insensitive" } },
      ],
    });
  }
  return and;
}

// ── Listing ──────────────────────────────────────────────────────────────────

const rowSelect = {
  id: true,
  category: true,
  type: true,
  title: true,
  content: true,
  badges: true,
  topic: true,
  status: true,
  supersededBy: true,
  visibility: true,
  confidence: true,
  sourceName: true,
  authorId: true,
  editedById: true,
  editedAt: true,
  createdAt: true,
  updatedAt: true,
  occurredAt: true,
  sourceDocumentId: true,
  project: { select: { id: true, name: true } },
  sourceDocument: {
    select: { id: true, title: true, url: true, sourceId: true, source: { select: { id: true, name: true, type: true, userId: true } } },
  },
} satisfies Prisma.OrgMemorySelect;

type Row = Prisma.OrgMemoryGetPayload<{ select: typeof rowSelect }>;

export interface PersonRef {
  id: string;
  name: string;
  avatarUrl: string | null;
}

export interface AdminMemoryRow {
  id: string;
  /** The admin can't open the source document: text fields are null. */
  redacted: boolean;
  title: string | null;
  content: string | null;
  topic: string | null;
  badges: string[];
  category: string;
  type: string | null;
  status: string;
  supersededBy: string | null;
  visibility: string;
  origin: "manual" | "extracted";
  confidence: number | null;
  /** Manual: who/what it was saved as ("Jane", "Noviant AI"). Extracted: the source name at extraction time. */
  sourceName: string | null;
  source: { id: string; name: string; type: string; extractionOff: boolean } | null;
  document: { id: string; title: string | null; url: string | null; extractionOff: boolean } | null;
  author: PersonRef | null;
  editedBy: PersonRef | null;
  editedAt: Date | null;
  createdAt: Date;
  updatedAt: Date | null;
  occurredAt: Date | null;
  project: { id: string; name: string } | null;
  mine: boolean;
}

export interface SourceFacet {
  id: string;
  name: string;
  type: string;
  count: number;
  extractionOff: boolean;
  offDocuments: number;
}

export interface AdminMemoryList {
  memories: AdminMemoryRow[];
  total: number;
  limit: number;
  offset: number;
  facets: {
    total: number;
    manual: number;
    extracted: number;
    edited: number;
    lowConfidence: number;
    /** Other people's private memories: never listed. */
    hiddenPrivate: number;
    /** From documents the admin can't open: listed without their text. */
    redacted: number;
    byStatus: Record<string, number>;
    byCategory: Record<string, number>;
    sources: SourceFacet[];
    authors: Array<PersonRef & { count: number }>;
    projects: Array<{ id: string; name: string }>;
  };
}

/** Everything the admin routes need about the caller's access. */
export async function adminContext(user: AdminUser) {
  const ctx = await getDocumentAccessContext(user);
  const sourcesManager = hasPermission(user.workspaceRole?.permissions, Permissions.SOURCES_MANAGE);
  return { ctx, sourcesManager };
}

type AdminCtx = Awaited<ReturnType<typeof adminContext>>;

/** A source's name, unless it is someone's private source the admin can't see in Sources either. */
function sourceLabel(source: { id: string; name: string; type: string; userId: string | null }, user: AdminUser, actx: AdminCtx): string {
  if (actx.sourcesManager || source.userId === user.id || actx.ctx.sourceIds.includes(source.id)) return source.name;
  return "A private source";
}

async function people(ids: Array<string | null>): Promise<Map<string, PersonRef>> {
  const unique = [...new Set(ids.filter((v): v is string => !!v))];
  if (!unique.length) return new Map();
  const rows = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true, email: true, avatarUrl: true } });
  return new Map(rows.map((u) => [u.id, { id: u.id, name: u.name || u.email, avatarUrl: u.avatarUrl }]));
}

function present(
  m: Row,
  readable: boolean,
  user: AdminUser,
  actx: AdminCtx,
  who: Map<string, PersonRef>,
  sourceConfigs: Map<string, unknown>
): AdminMemoryRow {
  const extracted = m.authorId === null && m.sourceDocumentId !== null;
  const src = m.sourceDocument?.source ?? null;
  const config = src ? sourceConfigs.get(src.id) : undefined;
  const label = src ? sourceLabel(src, user, actx) : null;
  return {
    id: m.id,
    redacted: !readable,
    title: readable ? m.title : null,
    content: readable ? m.content : null,
    topic: readable ? memoryTopic(m) : null,
    badges: readable ? visibleBadges(m.badges).filter((b) => b !== m.category && b !== m.type) : [],
    category: m.category,
    type: m.type,
    status: m.status,
    supersededBy: m.supersededBy,
    visibility: m.visibility,
    origin: extracted ? "extracted" : "manual",
    confidence: m.confidence,
    sourceName: readable || !src ? m.sourceName : label,
    source: src ? { id: src.id, name: label!, type: src.type, extractionOff: isSourceExtractionOff(config) } : null,
    document: m.sourceDocument
      ? {
          id: m.sourceDocument.id,
          title: readable ? m.sourceDocument.title : null,
          url: readable ? m.sourceDocument.url : null,
          extractionOff: extractionOffDocuments(config).includes(m.sourceDocument.id),
        }
      : null,
    author: m.authorId ? who.get(m.authorId) ?? { id: m.authorId, name: "A former member", avatarUrl: null } : null,
    editedBy: m.editedById ? who.get(m.editedById) ?? { id: m.editedById, name: "A former member", avatarUrl: null } : null,
    editedAt: m.editedAt,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    occurredAt: m.occurredAt,
    project: m.project,
    mine: m.authorId === user.id,
  };
}

function countMap<T extends string | null>(rows: Array<{ key: T; n: number }>): Record<string, number> {
  return Object.fromEntries(rows.filter((r) => r.key !== null).map((r) => [r.key as string, r.n]));
}

export async function listMemoriesForAdmin(
  user: AdminUser,
  filters: AdminMemoryFilters,
  page: { limit: number; offset: number }
): Promise<AdminMemoryList> {
  const actx = await adminContext(user);
  const base = manageableWhere(user.workspaceId, user.id);
  const where: Prisma.OrgMemoryWhereInput = { AND: [base, ...filterWhere(filters, actx.ctx)] };
  const readable = readableWhere(actx.ctx);

  const [rows, total, all, manual, extracted, edited, low, hiddenPrivate, redacted, byStatus, byCategory, byAuthor, sourceCounts, sources, projects] =
    await Promise.all([
      prisma.orgMemory.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: page.offset, take: page.limit, select: rowSelect }),
      prisma.orgMemory.count({ where }),
      prisma.orgMemory.count({ where: base }),
      prisma.orgMemory.count({ where: { AND: [base, MANUAL] } }),
      prisma.orgMemory.count({ where: { AND: [base, EXTRACTED] } }),
      prisma.orgMemory.count({ where: { AND: [base, { editedAt: { not: null } }] } }),
      prisma.orgMemory.count({ where: { AND: [base, { confidence: { lt: LOW_CONFIDENCE } }] } }),
      prisma.orgMemory.count({
        where: { workspaceId: user.workspaceId, visibility: "private", OR: [{ authorId: null }, { authorId: { not: user.id } }] },
      }),
      prisma.orgMemory.count({ where: { AND: [base, { sourceDocumentId: { not: null } }, { NOT: readable }] } }),
      prisma.orgMemory.groupBy({ by: ["status"], where: base, _count: { _all: true } }),
      prisma.orgMemory.groupBy({ by: ["category"], where: base, _count: { _all: true } }),
      prisma.orgMemory.groupBy({ by: ["authorId"], where: { AND: [base, { authorId: { not: null } }] }, _count: { _all: true } }),
      prisma.$queryRaw<Array<{ source_id: string; n: bigint }>>`
        SELECT d.source_id, count(*) AS n
        FROM org_memories m JOIN documents d ON d.id = m.source_document_id
        WHERE m.workspace_id = ${user.workspaceId}::uuid AND m.author_id IS NULL
          AND (m.visibility <> 'private')
        GROUP BY d.source_id`,
      prisma.source.findMany({ where: { workspaceId: user.workspaceId }, select: { id: true, name: true, type: true, userId: true, config: true } }),
      prisma.project.findMany({ where: { workspaceId: user.workspaceId }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 500 }),
    ]);

  const configs = new Map(sources.map((s) => [s.id, s.config as unknown]));
  const pageIds = rows.map((r) => r.id);
  const readableIds = pageIds.length
    ? new Set((await prisma.orgMemory.findMany({ where: { AND: [{ id: { in: pageIds } }, readable] }, select: { id: true } })).map((r) => r.id))
    : new Set<string>();
  const who = await people([...rows.flatMap((r) => [r.authorId, r.editedById]), ...byAuthor.map((a) => a.authorId)]);

  const counts = new Map(sourceCounts.map((c) => [c.source_id, Number(c.n)]));
  const sourceFacets: SourceFacet[] = sources
    .map((s) => ({
      id: s.id,
      name: sourceLabel(s, user, actx),
      type: s.type,
      count: counts.get(s.id) ?? 0,
      extractionOff: isSourceExtractionOff(s.config),
      offDocuments: extractionOffDocuments(s.config).length,
    }))
    .filter((s) => s.count > 0 || s.extractionOff || s.offDocuments > 0)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return {
    memories: rows.map((r) => present(r, readableIds.has(r.id), user, actx, who, configs)),
    total,
    limit: page.limit,
    offset: page.offset,
    facets: {
      total: all,
      manual,
      extracted,
      edited,
      lowConfidence: low,
      hiddenPrivate,
      redacted,
      byStatus: countMap(byStatus.map((s) => ({ key: s.status, n: s._count._all }))),
      byCategory: countMap(byCategory.map((s) => ({ key: s.category, n: s._count._all }))),
      sources: sourceFacets,
      authors: byAuthor
        .filter((a) => a.authorId)
        .map((a) => ({ ...(who.get(a.authorId!) ?? { id: a.authorId!, name: "A former member", avatarUrl: null }), count: a._count._all }))
        .sort((a, b) => b.count - a.count),
      projects,
    },
  };
}

// ── One memory ───────────────────────────────────────────────────────────────

/** The memory if the admin may govern it, with whether its text is readable to them. */
async function loadManageable(user: AdminUser, id: string, actx: AdminCtx) {
  const row = await prisma.orgMemory.findFirst({ where: { AND: [manageableWhere(user.workspaceId, user.id), { id }] } });
  if (!row) throw new MemoryAdminError("Memory not found", 404);
  const readable = row.sourceDocumentId
    ? (await prisma.orgMemory.count({ where: { AND: [{ id }, readableWhere(actx.ctx)] } })) > 0
    : true;
  return { row, readable };
}

export interface AdminMemoryPatch {
  title?: string;
  content?: string;
  category?: string;
  topic?: string | null;
  status?: MemoryStatus;
  /** With status "superseded": the memory that replaces it (optional). */
  supersededBy?: string | null;
  projectId?: string | null;
}

const TEXT_FIELDS = ["title", "content", "category", "topic", "projectId"] as const;

/**
 * Corrects one memory. Returns the names of the fields that changed (for the audit log; never values).
 * Text changes re-embed the memory. Status is set exactly as asked: no automatic supersede.
 */
export async function updateMemoryAsAdmin(user: AdminUser, id: string, patch: AdminMemoryPatch) {
  const actx = await adminContext(user);
  const { row: current, readable } = await loadManageable(user, id, actx);

  const wantsText = TEXT_FIELDS.some((f) => patch[f] !== undefined);
  if (wantsText && !readable) {
    throw new MemoryAdminError("This memory comes from a document you can't open. You can archive, restore or delete it, but not edit it.", 403);
  }

  const changed: string[] = [];
  const data: Prisma.OrgMemoryUncheckedUpdateInput = {};
  if (patch.title !== undefined && patch.title !== current.title) {
    data.title = patch.title;
    changed.push("title");
  }
  if (patch.content !== undefined && patch.content !== current.content) {
    data.content = patch.content;
    changed.push("content");
  }
  if (patch.category !== undefined && patch.category !== current.category) {
    data.category = patch.category;
    data.type = isMemoryType(patch.category) ? patch.category : null;
    changed.push("category");
  }
  const currentTopic = memoryTopic(current);
  const nextTopic = patch.topic !== undefined ? normalizeTopic(patch.topic) : currentTopic;
  if (nextTopic !== currentTopic) changed.push("topic");
  if (patch.projectId !== undefined && patch.projectId !== current.projectId) {
    if (patch.projectId) {
      const project = await prisma.project.findFirst({ where: { id: patch.projectId, workspaceId: user.workspaceId }, select: { id: true } });
      if (!project) throw new MemoryAdminError("That project isn't in this workspace", 400);
    }
    data.projectId = patch.projectId;
    changed.push("projectId");
  }
  if (patch.status !== undefined && (patch.status !== current.status || (patch.status === "superseded" && patch.supersededBy !== undefined))) {
    data.status = patch.status;
    if (patch.status === "superseded") {
      const by = patch.supersededBy ?? null;
      if (by) {
        if (by === id) throw new MemoryAdminError("A memory can't replace itself", 400);
        const other = await prisma.orgMemory.count({ where: { AND: [manageableWhere(user.workspaceId, user.id), { id: by }] } });
        if (!other) throw new MemoryAdminError("The replacing memory wasn't found", 400);
      }
      data.supersededBy = by;
    } else {
      data.supersededBy = null;
    }
    if (patch.status !== current.status) changed.push("status");
    else changed.push("supersededBy");
  }
  if (changed.length === 0) return { memoryId: id, changed, embedded: false, statusFrom: current.status, statusTo: current.status };

  // Text and type changes need the origin badge so re-extraction still recognises the item.
  if (changed.some((f) => f === "title" || f === "category" || f === "topic")) {
    data.badges = withOriginBadge(withTopic(current.badges, nextTopic), current);
    data.topic = nextTopic;
  }
  Object.assign(data, editStamp(user.id));
  const updated = await prisma.orgMemory.update({ where: { id }, data });

  let embedded = false;
  if (changed.some((f) => f === "title" || f === "content" || f === "category")) {
    ({ embedded } = await afterMemorySaved(updated, { created: false, userId: user.id, supersede: false }));
  }
  return { memoryId: id, changed, embedded, statusFrom: current.status, statusTo: updated.status };
}

// ── Deleting and archiving ───────────────────────────────────────────────────

/**
 * Deletes these memories of the workspace. Decisions they had superseded come back into force.
 * Callers have already narrowed `ids` to what the admin may govern.
 */
export async function deleteMemoryRows(workspaceId: string, ids: string[]): Promise<number> {
  let deleted = 0;
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    deleted += await prisma.$transaction(async (tx) => {
      await tx.orgMemory.updateMany({
        where: { workspaceId, supersededBy: { in: chunk }, id: { notIn: chunk } },
        data: { status: "active", supersededBy: null },
      });
      return (await tx.orgMemory.deleteMany({ where: { workspaceId, id: { in: chunk } } })).count;
    });
  }
  return deleted;
}

/** The subset of `ids` the admin may govern (other people's private memories drop out). */
async function manageableIds(user: AdminUser, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const rows = await prisma.orgMemory.findMany({
    where: { AND: [manageableWhere(user.workspaceId, user.id), { id: { in: unique } }] },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

export async function deleteMemoriesAsAdmin(user: AdminUser, ids: string[]) {
  const allowed = await manageableIds(user, ids);
  const deleted = await deleteMemoryRows(user.workspaceId, allowed);
  return { deleted, skipped: new Set(ids).size - allowed.length };
}

/** Archive ("archived") or restore ("active") many memories. Counts as a correction (sticky). */
export async function setStatusAsAdmin(user: AdminUser, ids: string[], status: "archived" | "active") {
  const allowed = await manageableIds(user, ids);
  if (!allowed.length) return { updated: 0, skipped: new Set(ids).size };
  const r = await prisma.orgMemory.updateMany({
    where: { workspaceId: user.workspaceId, id: { in: allowed } },
    data: { status, ...(status === "active" ? { supersededBy: null } : {}), ...editStamp(user.id) },
  });
  return { updated: r.count, skipped: new Set(ids).size - allowed.length };
}

// ── Forgetting a source or a document ────────────────────────────────────────

export type ForgetTarget = { sourceId: string; documentId?: undefined } | { documentId: string; sourceId?: undefined };

async function resolveTarget(user: AdminUser, target: ForgetTarget) {
  if (target.documentId) {
    const doc = await prisma.document.findFirst({ where: { id: target.documentId, workspaceId: user.workspaceId }, select: { id: true, sourceId: true } });
    if (!doc) throw new MemoryAdminError("Document not found", 404);
    return { sourceId: doc.sourceId, documentId: doc.id };
  }
  const source = await prisma.source.findFirst({ where: { id: target.sourceId, workspaceId: user.workspaceId }, select: { id: true } });
  if (!source) throw new MemoryAdminError("Source not found", 404);
  return { sourceId: source.id, documentId: null };
}

/**
 * Deletes every memory Noviant extracted from a source or one document (memories people wrote are
 * kept, even when they cite it). With `stopFuture`, Noviant also stops learning from it.
 */
export async function forgetLearnedFrom(user: AdminUser, target: ForgetTarget, options: { stopFuture?: boolean } = {}) {
  const t = await resolveTarget(user, target);
  const rows = await prisma.orgMemory.findMany({
    where: {
      AND: [
        manageableWhere(user.workspaceId, user.id),
        EXTRACTED,
        t.documentId ? { sourceDocumentId: t.documentId } : { sourceDocument: { sourceId: t.sourceId } },
      ],
    },
    select: { id: true },
  });
  // Stop first, so a sync running right now can't add new ones after the delete.
  if (options.stopFuture) await setExtraction(user, target, false);
  const deleted = await deleteMemoryRows(user.workspaceId, rows.map((r) => r.id));
  return { deleted, sourceId: t.sourceId, documentId: t.documentId, stopped: !!options.stopFuture };
}

/**
 * Turns automatic extraction off or back on for a source or one document. Written with one jsonb update,
 * so a concurrent config change (token refresh, scope edit) is not lost.
 */
export async function setExtraction(user: AdminUser, target: ForgetTarget, enabled: boolean) {
  const t = await resolveTarget(user, target);
  if (!t.documentId) {
    if (enabled) {
      await prisma.$executeRaw`UPDATE sources SET config = COALESCE(config, '{}'::jsonb) - ${EXTRACTION_CONFIG_KEY}::text WHERE id = ${t.sourceId}::uuid`;
    } else {
      await prisma.$executeRaw`UPDATE sources SET config = COALESCE(config, '{}'::jsonb) || jsonb_build_object(${EXTRACTION_CONFIG_KEY}::text, 'off') WHERE id = ${t.sourceId}::uuid`;
    }
    return { sourceId: t.sourceId, documentId: null, enabled };
  }
  if (enabled) {
    await prisma.$executeRaw`
      UPDATE sources SET config = jsonb_set(COALESCE(config, '{}'::jsonb), ARRAY[${EXTRACTION_OFF_DOCS_KEY}::text],
        COALESCE((SELECT jsonb_agg(x) FROM jsonb_array_elements(COALESCE(config -> ${EXTRACTION_OFF_DOCS_KEY}::text, '[]'::jsonb)) x WHERE x <> to_jsonb(${t.documentId}::text)), '[]'::jsonb))
      WHERE id = ${t.sourceId}::uuid`;
  } else {
    const changed = await prisma.$executeRaw`
      UPDATE sources SET config = jsonb_set(COALESCE(config, '{}'::jsonb), ARRAY[${EXTRACTION_OFF_DOCS_KEY}::text],
        COALESCE(config -> ${EXTRACTION_OFF_DOCS_KEY}::text, '[]'::jsonb) || to_jsonb(${t.documentId}::text))
      WHERE id = ${t.sourceId}::uuid
        AND NOT COALESCE(config -> ${EXTRACTION_OFF_DOCS_KEY}::text, '[]'::jsonb) @> to_jsonb(ARRAY[${t.documentId}::text])
        AND jsonb_array_length(COALESCE(config -> ${EXTRACTION_OFF_DOCS_KEY}::text, '[]'::jsonb)) < ${MAX_EXTRACTION_OFF_DOCS}`;
    if (changed === 0) {
      const source = await prisma.source.findUnique({ where: { id: t.sourceId }, select: { config: true } });
      if (!extractionOffDocuments(source?.config).includes(t.documentId)) {
        throw new MemoryAdminError(`Noviant is already ignoring ${MAX_EXTRACTION_OFF_DOCS} documents of this source. Stop learning from the whole source instead.`, 400);
      }
    }
  }
  return { sourceId: t.sourceId, documentId: t.documentId, enabled };
}

export { MEMORY_STATUSES };
