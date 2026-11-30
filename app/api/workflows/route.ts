import { requirePermission } from "@/lib/auth-server";
import { WorkflowPermissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { workflowInputSchema, triggerIconFor } from "./schema";
import { logAudit } from "@/lib/audit";

export async function GET() {
  try {
    const user = await requirePermission(WorkflowPermissions.READ);

    const workflows = await prisma.workflow.findMany({
      where: { workspaceId: user.workspaceId },
      orderBy: { createdAt: "desc" },
    });

    const activities = await prisma.workflowActivity.findMany({
      where: { workspaceId: user.workspaceId },
      orderBy: { createdAt: "desc" },
      take: 20,
    });

    return successResponse({ workflows, activities });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("GET /api/workflows error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}

// POST /api/workflows: save a workflow definition. Nothing is scheduled or executed.
export async function POST(req: Request) {
  try {
    const user = await requirePermission(WorkflowPermissions.MANAGE);
    const parsed = workflowInputSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid workflow", 400);
    const data = parsed.data;
    const ownerName = data.ownerName || user.name || user.email;

    const workflow = await prisma.workflow.create({
      data: {
        workspaceId: user.workspaceId,
        title: data.title,
        desc: data.desc,
        icon: data.icon,
        iconBg: "",
        iconCol: "",
        triggerType: data.triggerType,
        triggerIcon: triggerIconFor(data.triggerType),
        triggerDesc: data.triggerDesc,
        status: data.status,
        owner: data.owner || ownerName.slice(0, 2).toUpperCase(),
        ownerBg: "",
        ownerName,
        executions: 0,
        lastRun: "—",
        lastRunTime: "",
      },
    });

    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "workflow.create", targetType: "workflow", targetId: workflow.id, details: JSON.stringify({ title: workflow.title }), request: req });
    return successResponse({ workflow });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("POST /api/workflows error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
