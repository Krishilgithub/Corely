import { requirePermission } from "@/lib/auth-server";
import { WorkflowPermissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { workflowUpdateSchema, triggerIconFor } from "../schema";
import { logAudit } from "@/lib/audit";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requirePermission(WorkflowPermissions.MANAGE);
    const { id } = await params;
    const parsed = workflowUpdateSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid workflow", 400);
    const { triggerType, ...rest } = parsed.data;

    const workflow = await prisma.workflow.updateMany({
      where: {
        id,
        workspaceId: user.workspaceId,
      },
      // Only the fields the edit form may change. Never let the client set
      // workspaceId, id, run counts or timestamps. Colours come from the UI's tokens, so
      // any old hex values are cleared on save.
      data: {
        ...rest,
        ...(triggerType ? { triggerType, triggerIcon: triggerIconFor(triggerType) } : {}),
        iconBg: "",
        iconCol: "",
        ownerBg: "",
      },
    });

    if (workflow.count === 0) {
      return errorResponse("Workflow not found", 404);
    }

    const updated = await prisma.workflow.findFirst({ where: { id, workspaceId: user.workspaceId } });
    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "workflow.update", targetType: "workflow", targetId: id, details: JSON.stringify({ title: updated?.title, fields: Object.keys(parsed.data) }), request: req });
    return successResponse({ workflow: updated });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("PATCH /api/workflows/[id] error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requirePermission(WorkflowPermissions.MANAGE);
    const { id } = await params;

    const result = await prisma.workflow.deleteMany({
      where: {
        id,
        workspaceId: user.workspaceId,
      },
    });

    if (result.count === 0) {
      return errorResponse("Workflow not found", 404);
    }

    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "workflow.delete", targetType: "workflow", targetId: id, details: JSON.stringify({}), request: req });
    return successResponse({ success: true });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("DELETE /api/workflows/[id] error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
