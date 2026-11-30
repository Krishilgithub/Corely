import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getVisibleSourceIds } from "@/lib/source-access";
import { z } from "zod";
import { logAudit } from "@/lib/audit";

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
});

const memoryUpdateSchema = memorySchema.omit({ sourceName: true }).partial();

function routeError(error: unknown, label: string) {
  if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
  if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
  console.error(`${label} error:`, error);
  return errorResponse("Internal Server Error", 500);
}

/**
 * GET /api/memory?limit=25&offset=0&category=decision&source=Notion&q=pricing
 *
 * Org memory only: decisions, facts and notes people saved, plus items Corely
 * extracted from project documents. Synced documents are not memory; they are
 * listed on the Sources page. Extracted items are only shown when the caller may read the
 * source of the document they came from.
 */

/** Memories this user may see: hand-written ones, and ones from documents of visible sources. */
async function visibleMemoryScope(user: Parameters<typeof getVisibleSourceIds>[0]): Promise<Prisma.OrgMemoryWhereInput> {
  const visible = await getVisibleSourceIds(user);
  return {
    workspaceId: user.workspaceId,
    OR: [{ sourceDocumentId: null }, { sourceDocument: { sourceId: { in: visible } } }],
  };
}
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

    const scope = await visibleMemoryScope(user);
    const filters: Prisma.OrgMemoryWhereInput[] = [scope];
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

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    const [memories, total, byCategory, bySource, overall, addedThisMonth, extracted] = await Promise.all([
      prisma.orgMemory.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: offset,
        take: limit,
        include: {
          project: { select: { id: true, name: true } },
          sourceDocument: { select: { id: true, title: true, url: true, source: { select: { type: true } } } },
        },
      }),
      prisma.orgMemory.count({ where }),
      prisma.orgMemory.groupBy({ by: ["category"], where: scope, _count: { _all: true } }),
      prisma.orgMemory.groupBy({ by: ["sourceName"], where: scope, _count: { _all: true } }),
      prisma.orgMemory.count({ where: scope }),
      prisma.orgMemory.count({ where: { AND: [scope, { createdAt: { gte: monthStart } }] } }),
      prisma.orgMemory.count({ where: { AND: [scope, { sourceDocumentId: { not: null } }] } }),
    ]);

    return successResponse({
      memories: memories.map((m) => ({
        id: m.id,
        category: m.category,
        title: m.title,
        content: m.content,
        badges: Array.isArray(m.badges) ? m.badges : [],
        sourceName: m.sourceName,
        avatarUrl: m.avatarUrl,
        createdAt: m.createdAt,
        occurredAt: m.occurredAt,
        project: m.project,
        sourceDocument: m.sourceDocument
          ? { id: m.sourceDocument.id, title: m.sourceDocument.title, url: m.sourceDocument.url, type: m.sourceDocument.source.type }
          : null,
      })),
      total,
      limit,
      offset,
      stats: {
        total: overall,
        addedThisMonth,
        extracted,
        byCategory: Object.fromEntries(byCategory.map((c) => [c.category, c._count._all])),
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

    const { category, title, content, badges, sourceName } = result.data;

    const memory = await prisma.orgMemory.create({
      data: {
        workspaceId: user.workspaceId,
        category: category || "knowledge",
        title,
        content,
        badges: badges || [],
        sourceName: sourceName || user.name || user.email,
        avatarUrl: user.avatarUrl || null,
      }
    });

    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "memory.create", targetType: "memory", targetId: memory.id, details: JSON.stringify({ category: memory.category }), request });
    return successResponse({ memory });
  } catch (error) {
    return routeError(error, "POST /api/memory");
  }
}

// PATCH /api/memory?id=...: edit the title, content, category or tags of a memory.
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

    // A memory from a source the caller can't read is "not found" for them.
    const scope = await visibleMemoryScope(user);
    const updated = await prisma.orgMemory.updateMany({
      where: { AND: [scope, { id }] },
      data: result.data,
    });
    if (updated.count === 0) return errorResponse("Memory not found", 404);

    const memory = await prisma.orgMemory.findFirst({ where: { id, workspaceId: user.workspaceId } });
    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "memory.update", targetType: "memory", targetId: id, details: JSON.stringify({ fields: Object.keys(result.data) }), request });
    return successResponse({ memory });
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

    const scope = await visibleMemoryScope(user);
    const deleted = await prisma.orgMemory.deleteMany({
      where: { AND: [scope, { id }] },
    });

    if (deleted.count === 0) {
      return errorResponse("Memory not found", 404);
    }

    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "memory.delete", targetType: "memory", targetId: id, details: JSON.stringify({}), request });
    return successResponse({ success: true });
  } catch (error) {
    return routeError(error, "DELETE /api/memory");
  }
}
