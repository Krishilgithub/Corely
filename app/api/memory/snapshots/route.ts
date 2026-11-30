import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { captureMemory, readSnapshotContent } from "@/lib/memory/snapshots";

export const dynamic = 'force-dynamic';

const snapshotSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(120),
  summary: z.string().trim().max(500).optional(),
});

function routeError(error: unknown, label: string) {
  if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
  if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
  console.error(`${label} error:`, error);
  return errorResponse("Internal Server Error", 500);
}

// GET /api/memory/snapshots — the workspace's snapshots (without their content).
export async function GET() {
  try {
    const user = await requirePermission(Permissions.MEMORY_READ);
    const snapshots = await prisma.memorySnapshot.findMany({
      where: { workspaceId: user.workspaceId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return successResponse({
      snapshots: snapshots.map((s) => {
        const content = readSnapshotContent(s.content);
        return { id: s.id, title: s.title, summary: s.summary, createdAt: s.createdAt, createdById: s.createdById, count: content?.count ?? 0, hasContent: !!content };
      }),
    });
  } catch (error) {
    return routeError(error, "GET /api/memory/snapshots");
  }
}

// POST /api/memory/snapshots { title, summary? } — freeze the memory everyone in the workspace can see.
export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.MEMORY_WRITE);
    const result = snapshotSchema.safeParse(await request.json().catch(() => null));
    if (!result.success) return errorResponse(result.error.issues[0]?.message || "Invalid payload", 400);

    const content = await captureMemory(user.workspaceId);
    const snapshot = await prisma.memorySnapshot.create({
      data: {
        workspaceId: user.workspaceId,
        title: result.data.title,
        summary: result.data.summary || `${content.count} memor${content.count === 1 ? "y" : "ies"}`,
        content: JSON.parse(JSON.stringify(content)),
        createdById: user.id,
      },
    });

    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "memory.snapshot_create", targetType: "memory_snapshot", targetId: snapshot.id, details: JSON.stringify({ title: snapshot.title, count: content.count }), request });
    return successResponse({ snapshot: { id: snapshot.id, title: snapshot.title, summary: snapshot.summary, createdAt: snapshot.createdAt, count: content.count, hasContent: true } });
  } catch (error) {
    return routeError(error, "POST /api/memory/snapshots");
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.MEMORY_WRITE);
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return errorResponse("Missing id", 400);
    if (!z.string().uuid().safeParse(id).success) return errorResponse("Snapshot not found", 404);

    const deleted = await prisma.memorySnapshot.deleteMany({ where: { id, workspaceId: user.workspaceId } });
    if (deleted.count === 0) return errorResponse("Snapshot not found", 404);

    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "memory.snapshot_delete", targetType: "memory_snapshot", targetId: id, details: JSON.stringify({}), request });
    return successResponse({ success: true });
  } catch (error) {
    return routeError(error, "DELETE /api/memory/snapshots");
  }
}
