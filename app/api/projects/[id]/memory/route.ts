import { requirePermission } from "@/lib/auth-server";
import { prisma } from "@/lib/db";
import { Permissions } from "@/lib/rbac";
import { successResponse } from "@/lib/api-response";
import { projectRouteError, getWorkspaceProject } from "@/lib/projects";
import { memoryReadWhere, memoryScopeFor } from "@/lib/memory/access";
import { afterMemorySaved } from "@/lib/memory/manual";
import { memoryTopic } from "@/lib/memory/types";
import { calculateTemporalConfidence } from "@/lib/freshness";
import { memoryFreshnessDate } from "./freshness";
import { MEMORY_TYPES, type MemoryType } from "@/lib/project-memory";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/projects/:id/memory?type=decision&q=&limit=50&status=active|superseded|all
// Memories the caller may see (lib/memory/access.ts: private ones only for their author, extracted ones
// only when the caller may open the document). Active ones by default. Newest first.
export async function GET(req: Request, { params }: Ctx) {
  try {
    const user = await requirePermission(Permissions.PROJECTS_READ);
    const { id } = await params;
    await getWorkspaceProject(id, user.workspaceId);

    const url = new URL(req.url);
    const type = url.searchParams.get("type");
    const q = url.searchParams.get("q")?.trim();
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 100)));

    const status = url.searchParams.get("status") || "active";
    const readable = memoryReadWhere(await memoryScopeFor(user));
    const where = {
      projectId: id,
      ...(type && MEMORY_TYPES.includes(type as MemoryType) ? { type } : {}),
      ...(status === "all" ? { status: { not: "archived" } } : { status: status === "superseded" ? "superseded" : "active" }),
      ...(q ? { OR: [{ title: { contains: q, mode: "insensitive" as const } }, { content: { contains: q, mode: "insensitive" as const } }] } : {}),
      AND: [readable],
    };

    const [rows, byType, pending] = await Promise.all([
      prisma.orgMemory.findMany({
        where,
        orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
        take: limit,
        include: {
          sourceDocument: {
            select: { id: true, title: true, url: true, fileType: true, updatedAt: true, sourceUpdatedAt: true, source: { select: { type: true, name: true } } },
          },
        },
      }),
      prisma.orgMemory.groupBy({
        by: ["type"],
        where: { projectId: id, status: "active", AND: [readable] },
        _count: { _all: true },
      }),
      prisma.$queryRaw<Array<{ n: bigint }>>`
        SELECT COUNT(*) AS n FROM document_projects dp JOIN documents d ON d.id = dp.document_id
        WHERE dp.project_id = ${id}::uuid AND dp.status = 'confirmed' AND d.raw_content IS NOT NULL
          AND dp.extracted_hash IS DISTINCT FROM COALESCE(d.content_hash, md5(d.raw_content))`,
    ]);

    return successResponse({
      counts: Object.fromEntries(byType.map(b => [b.type ?? "fact", b._count._all])),
      pendingDocuments: Number(pending[0]?.n ?? 0),
      items: rows.map(m => {
        const doc = m.sourceDocument;
        const freshness = calculateTemporalConfidence(memoryFreshnessDate(m, doc), m.createdAt, doc?.fileType ?? undefined);
        return {
          id: m.id,
          type: (m.type ?? "fact") as MemoryType,
          title: m.title,
          content: m.content,
          occurredAt: m.occurredAt ?? m.createdAt,
          confidence: m.confidence,
          manual: !m.sourceDocumentId || !!m.authorId,
          status: m.status,
          topic: memoryTopic(m),
          visibility: m.visibility,
          freshness,
          source: doc
            ? { documentId: doc.id, title: doc.title, url: doc.url, type: doc.source.type, name: doc.source.name }
            : { documentId: null, title: null, url: null, type: "manual", name: m.sourceName },
        };
      }),
    });
  } catch (error) {
    return projectRouteError(error, "GET /api/projects/[id]/memory");
  }
}

// POST /api/projects/:id/memory  { type, title, content, occurredAt? } — add a memory by hand.
export async function POST(req: Request, { params }: Ctx) {
  try {
    const user = await requirePermission(Permissions.PROJECTS_MANAGE);
    const { id } = await params;
    const project = await getWorkspaceProject(id, user.workspaceId);

    const body = await req.json().catch(() => ({}));
    const type = String(body.type ?? "");
    const title = String(body.title ?? "").trim();
    const content = String(body.content ?? "").trim();
    if (!MEMORY_TYPES.includes(type as MemoryType)) throw new Error("Invalid: Choose a memory type");
    if (!title) throw new Error("Invalid: A title is required");
    if (title.length > 140) throw new Error("Invalid: The title must be 140 characters or fewer");
    if (content.length > 2000) throw new Error("Invalid: The details must be 2,000 characters or fewer");
    const occurredAt = body.occurredAt ? new Date(String(body.occurredAt)) : new Date();
    if (Number.isNaN(occurredAt.getTime())) throw new Error("Invalid: The date is not valid");

    const memory = await prisma.orgMemory.create({
      data: {
        workspaceId: project.workspaceId,
        projectId: id,
        authorId: user.id,
        type,
        category: type,
        title,
        content: content || title,
        badges: [type, "manual"],
        sourceName: user.name || user.email,
        occurredAt,
        confidence: 1,
        status: "active",
        visibility: "workspace",
      },
    });
    await afterMemorySaved(memory, { created: true, userId: user.id });
    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "memory.create", targetType: "memory", targetId: memory.id, details: JSON.stringify({ projectId: id, type }), request: req });
    return successResponse(memory, 201);
  } catch (error) {
    return projectRouteError(error, "POST /api/projects/[id]/memory");
  }
}
