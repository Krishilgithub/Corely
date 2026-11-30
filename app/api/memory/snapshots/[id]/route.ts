import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { captureMemory, diffSnapshots, readSnapshotContent } from "@/lib/memory/snapshots";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/memory/snapshots/:id                 the snapshot and its frozen items
 * GET /api/memory/snapshots/:id?compare=current what changed from the snapshot to memory now
 * GET /api/memory/snapshots/:id?compare=<id>    what changed from snapshot <id> to this one
 */
export async function GET(req: Request, { params }: Ctx) {
  try {
    const user = await requirePermission(Permissions.MEMORY_READ);
    const { id } = await params;
    if (!UUID.test(id)) return errorResponse("Snapshot not found", 404);
    const snap = await prisma.memorySnapshot.findFirst({ where: { id, workspaceId: user.workspaceId } });
    if (!snap) return errorResponse("Snapshot not found", 404);
    const content = readSnapshotContent(snap.content);
    if (!content) return errorResponse("This snapshot was saved before snapshots captured memory, so it has nothing to show or compare.", 409);

    const compare = new URL(req.url).searchParams.get("compare");
    const head = { id: snap.id, title: snap.title, summary: snap.summary, createdAt: snap.createdAt, count: content.count, truncated: content.truncated };
    if (!compare) return successResponse({ snapshot: head, items: content.items });

    if (compare === "current") {
      const now = await captureMemory(user.workspaceId);
      return successResponse({ snapshot: head, against: { id: "current", title: "Memory now", createdAt: now.capturedAt }, diff: diffSnapshots(content, now) });
    }
    if (!UUID.test(compare)) return errorResponse("Snapshot not found", 404);
    const other = await prisma.memorySnapshot.findFirst({ where: { id: compare, workspaceId: user.workspaceId } });
    const otherContent = other ? readSnapshotContent(other.content) : null;
    if (!other || !otherContent) return errorResponse("Snapshot not found", 404);
    // Always older → newer.
    const [before, after, beforeRow] = other.createdAt <= snap.createdAt ? [otherContent, content, other] : [content, otherContent, snap];
    return successResponse({
      snapshot: head,
      against: { id: other.id, title: other.title, createdAt: other.createdAt },
      olderFirst: beforeRow.id,
      diff: diffSnapshots(before, after),
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    console.error("GET /api/memory/snapshots/[id] error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
