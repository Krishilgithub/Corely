import { requirePermission } from "@/lib/auth-server";
import { prisma } from "@/lib/db";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { projectRouteError, getWorkspaceProject } from "@/lib/projects";
import { memoryReadWhere, memoryScopeFor } from "@/lib/memory/access";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; memoryId: string }> };

// DELETE /api/projects/:id/memory/:memoryId
// Note: a memory extracted from a document comes back if that document
// changes and is read again. Remove the document from the project to stop that.
export async function DELETE(_req: Request, { params }: Ctx) {
  try {
    const user = await requirePermission(Permissions.PROJECTS_MANAGE);
    const { id, memoryId } = await params;
    await getWorkspaceProject(id, user.workspaceId);
    if (!/^[0-9a-f-]{36}$/i.test(memoryId)) return errorResponse("Memory not found", 404);
    // A memory from a source the caller can't read is "not found" for them.
    const readable = memoryReadWhere(await memoryScopeFor(user));
    const memory = await prisma.orgMemory.findFirst({
      where: { AND: [readable, { id: memoryId, projectId: id }] },
      select: { id: true },
    });
    if (!memory) return errorResponse("Memory not found", 404);
    // Decisions this one had superseded come back into force.
    await prisma.orgMemory.updateMany({ where: { supersededBy: memoryId, workspaceId: user.workspaceId }, data: { status: "active", supersededBy: null } });
    await prisma.orgMemory.delete({ where: { id: memoryId } });
    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "memory.delete", targetType: "memory", targetId: memoryId, details: JSON.stringify({ projectId: id }), request: _req });
    return successResponse({ id: memoryId });
  } catch (error) {
    return projectRouteError(error, "DELETE /api/projects/[id]/memory/[memoryId]");
  }
}
