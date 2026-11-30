import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { memoryReadWhere, memoryScopeFor, MEMORY_STATUSES } from "@/lib/memory/access";
import { afterMemorySaved } from "@/lib/memory/manual";
import { hiddenBadges, isMemoryType, memoryTopic, normalizeTopic, visibleBadges, withTopic } from "@/lib/memory/types";
import { editStamp, withOriginBadge } from "@/lib/memory/edits";

export const dynamic = 'force-dynamic';

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

const memorySchema = z.object({
  category: z.string().trim().min(1).max(40).optional(),
  title: z.string().trim().min(1, "Title is required").max(200),
  content: z.string().trim().min(1, "Content is required").max(5000),
  badges: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
  // Where the memory came from, e.g. "Corely AI" for a saved answer. Defaults to the author.
  sourceName: z.string().trim().min(1).max(80).optional(),
  // What the memory is about; decisions on the same topic supersede each other.
  topic: z.string().trim().max(60).nullable().optional(),
  // "private": only the author sees it and Corely uses it only in the author's answers.
  visibility: z.enum(["workspace", "private"]).optional(),
});

const memoryUpdateSchema = memorySchema.omit({ sourceName: true }).partial().extend({
  // Archive a memory, or put a superseded decision back in force.
  status: z.enum(MEMORY_STATUSES).optional(),
});

function routeError(error: unknown, label: string) {
  if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
  if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
  console.error(`${label} error:`, error);
  return errorResponse("Internal Server Error", 500);
}

type MemoryRow = Prisma.OrgMemoryGetPayload<{
  include: {
    project: { select: { id: true; name: true } };
    sourceDocument: { select: { id: true; title: true; url: true; source: { select: { type: true } } } };
  };
}>;

function present(m: MemoryRow, viewerId: string) {
  return {
    id: m.id,
    category: m.category,
    type: m.type,
    title: m.title,
    content: m.content,
    // The type badge extraction adds repeats the category: not shown as a tag.
    badges: visibleBadges(m.badges).filter((b) => b !== m.category && b !== m.type),
    topic: memoryTopic(m),
    status: m.status,
    supersededBy: m.supersededBy,
    visibility: m.visibility,
    mine: m.authorId === viewerId,
    extracted: !!m.sourceDocumentId && !m.authorId,
    confidence: m.confidence,
    sourceName: m.sourceName,
    avatarUrl: m.avatarUrl,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    occurredAt: m.occurredAt,
    project: m.project,
    sourceDocument: m.sourceDocument
      ? { id: m.sourceDocument.id, title: m.sourceDocument.title, url: m.sourceDocument.url, type: m.sourceDocument.source.type }
      : null,
  };
}

const include = {
  project: { select: { id: true, name: true } },
  sourceDocument: { select: { id: true, title: true, url: true, source: { select: { type: true } } } },
} as const;

/**
 * GET /api/memory?limit=25&offset=0&category=decision&source=Notion&q=pricing&status=active
 *
 * Org memory: decisions, facts and notes people saved, and what Corely extracted from documents.
 * Only memories the caller may see (lib/memory/access.ts): private ones only for their author, and
 * extracted ones only when the caller may open the source document (source visibility + document ACL).
 * status: active (default) | superseded | archived | all.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.MEMORY_READ);

    const { searchParams } = new URL(request.url);
    const limitParam = Number.parseInt(searchParams.get("limit") ?? "", 10);
    const offsetParam = Number.parseInt(searchParams.get("offset") ?? "", 10);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), MAX_LIMIT) : DEFAULT_LIMIT;
    const offset = Number.isFinite(offsetParam) ? Math.max(offsetParam, 0) : 0;
    const category = searchParams.get("category")?.trim();
    const source = searchParams.get("source")?.trim();
    const q = searchParams.get("q")?.trim();
    const status = searchParams.get("status")?.trim() || "active";
    const id = searchParams.get("id")?.trim();

    const scope = memoryReadWhere(await memoryScopeFor(user));
    const filters: Prisma.OrgMemoryWhereInput[] = [scope];
    if (id) {
      if (!z.string().uuid().safeParse(id).success) return errorResponse("Memory not found", 404);
      filters.push({ id });
    } else if (status !== "all" && (MEMORY_STATUSES as readonly string[]).includes(status)) {
      filters.push({ status });
    }
    if (category && category !== "all") filters.push({ category });
    if (source && source !== "all") filters.push({ sourceName: source });
    if (q) {
      filters.push({
        OR: [
          { title: { contains: q, mode: "insensitive" } },
          { content: { contains: q, mode: "insensitive" } },
          { sourceName: { contains: q, mode: "insensitive" } },
        ],
      });
    }
    const where: Prisma.OrgMemoryWhereInput = { AND: filters };
    const active: Prisma.OrgMemoryWhereInput = { AND: [scope, { status: "active" }] };

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    const [memories, total, byCategory, bySource, byStatus, overall, addedThisMonth, extracted] = await Promise.all([
      prisma.orgMemory.findMany({ where, orderBy: { createdAt: "desc" }, skip: offset, take: limit, include }),
      prisma.orgMemory.count({ where }),
      prisma.orgMemory.groupBy({ by: ["category"], where: active, _count: { _all: true } }),
      prisma.orgMemory.groupBy({ by: ["sourceName"], where: active, _count: { _all: true } }),
      prisma.orgMemory.groupBy({ by: ["status"], where: scope, _count: { _all: true } }),
      prisma.orgMemory.count({ where: active }),
      prisma.orgMemory.count({ where: { AND: [active, { createdAt: { gte: monthStart } }] } }),
      prisma.orgMemory.count({ where: { AND: [active, { sourceDocumentId: { not: null } }, { authorId: null }] } }),
    ]);

    return successResponse({
      memories: memories.map((m) => present(m, user.id)),
      total,
      limit,
      offset,
      stats: {
        total: overall,
        addedThisMonth,
        extracted,
        byCategory: Object.fromEntries(byCategory.map((c) => [c.category, c._count._all])),
        byStatus: Object.fromEntries(byStatus.map((c) => [c.status, c._count._all])),
        bySource: bySource
          .map((s) => ({ name: s.sourceName, count: s._count._all }))
          .sort((a, b) => b.count - a.count),
      },
    });
  } catch (error) {
    return routeError(error, "GET /api/memory");
  }
}

// POST /api/memory: a person saves a memory. Unless the caller names a source, the author is recorded as it.
export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.MEMORY_WRITE);

    const body = await request.json().catch(() => null);
    const result = memorySchema.safeParse(body);
    if (!result.success) {
      return errorResponse(result.error.issues[0]?.message || "Invalid payload", 400);
    }

    const { category, title, content, badges, sourceName, topic, visibility } = result.data;
    const cat = category || "knowledge";

    const memory = await prisma.orgMemory.create({
      data: {
        workspaceId: user.workspaceId,
        authorId: user.id,
        category: cat,
        type: isMemoryType(cat) ? cat : null,
        title,
        content,
        badges: withTopic(badges || [], normalizeTopic(topic ?? null)),
        topic: normalizeTopic(topic ?? null),
        sourceName: sourceName || user.name || user.email,
        avatarUrl: user.avatarUrl || null,
        visibility: visibility ?? "workspace",
        status: "active",
        occurredAt: new Date(),
        confidence: 1,
      },
      include,
    });
    await afterMemorySaved(memory, { created: true, userId: user.id });

    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "memory.create", targetType: "memory", targetId: memory.id, details: JSON.stringify({ category: memory.category, visibility: memory.visibility }), request });
    return successResponse({ memory: present(memory, user.id) });
  } catch (error) {
    return routeError(error, "POST /api/memory");
  }
}

// PATCH /api/memory?id=...: edit the title, content, category, tags, topic, visibility or status.
export async function PATCH(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.MEMORY_WRITE);

    const id = new URL(request.url).searchParams.get("id");
    if (!id) return errorResponse("Missing id", 400);
    if (!z.string().uuid().safeParse(id).success) return errorResponse("Memory not found", 404);

    const body = await request.json().catch(() => null);
    const result = memoryUpdateSchema.safeParse(body);
    if (!result.success) {
      return errorResponse(result.error.issues[0]?.message || "Invalid payload", 400);
    }

    // A memory the caller can't see is "not found" for them.
    const scope = memoryReadWhere(await memoryScopeFor(user));
    const current = await prisma.orgMemory.findFirst({ where: { AND: [scope, { id }] } });
    if (!current) return errorResponse("Memory not found", 404);

    const { badges, topic, visibility, status, category, ...rest } = result.data;
    // Only the author decides who sees a memory they wrote; extracted memories follow their document.
    if (visibility !== undefined && visibility !== current.visibility) {
      if (current.authorId !== user.id) return errorResponse("Only the person who saved this memory can change who sees it", 403);
    }

    // A person's correction: automatic re-extraction never overwrites or supersedes it (lib/memory/edits.ts).
    const data: Prisma.OrgMemoryUpdateInput = { ...rest, ...editStamp(user.id) };
    if (category) {
      data.category = category;
      data.type = isMemoryType(category) ? category : current.type;
    }
    const textChanged = rest.title !== undefined || topic !== undefined || category !== undefined;
    if (badges !== undefined || textChanged) {
      // Hidden bookkeeping badges (origin key) survive a new tag list.
      const tags = [...(badges ?? visibleBadges(current.badges)), ...hiddenBadges(current.badges)];
      const nextTopic = topic !== undefined ? normalizeTopic(topic) : memoryTopic(current);
      const next = withTopic(tags, nextTopic);
      data.topic = nextTopic;
      // Title, topic or type changes need the origin key so re-extraction still recognises the item.
      data.badges = textChanged ? withOriginBadge(next, current) : next;
    }
    if (visibility) data.visibility = visibility;
    if (status) {
      data.status = status;
      if (status === "active") data.supersededBy = null;
    }

    const memory = await prisma.orgMemory.update({ where: { id }, data, include });
    if (rest.title !== undefined || rest.content !== undefined || topic !== undefined || category !== undefined) {
      await afterMemorySaved(memory, { created: false, userId: user.id });
    }
    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "memory.update", targetType: "memory", targetId: id, details: JSON.stringify({ fields: Object.keys(result.data) }), request });
    return successResponse({ memory: present(memory, user.id) });
  } catch (error) {
    return routeError(error, "PATCH /api/memory");
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.MEMORY_WRITE);

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return errorResponse("Missing id", 400);
    }
    if (!z.string().uuid().safeParse(id).success) return errorResponse("Memory not found", 404);

    const scope = memoryReadWhere(await memoryScopeFor(user));
    const target = await prisma.orgMemory.findFirst({ where: { AND: [scope, { id }] }, select: { id: true } });
    if (!target) return errorResponse("Memory not found", 404);

    // Decisions this one had superseded come back into force.
    await prisma.orgMemory.updateMany({ where: { supersededBy: id, workspaceId: user.workspaceId }, data: { status: "active", supersededBy: null } });
    await prisma.orgMemory.delete({ where: { id } });

    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "memory.delete", targetType: "memory", targetId: id, details: JSON.stringify({}), request });
    return successResponse({ success: true });
  } catch (error) {
    return routeError(error, "DELETE /api/memory");
  }
}
