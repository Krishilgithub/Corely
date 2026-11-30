/** GET /api/workflows/:id/runs — run history with step details and errors (workflows read). */
import { requirePermission } from "@/lib/auth-server";
import { WorkflowPermissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { routeError, serializeRun, UUID_RE } from "../../schema";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requirePermission(WorkflowPermissions.READ);
    const { id } = await params;
    if (!UUID_RE.test(id)) return errorResponse("Workflow not found", 404);
    const workflow = await prisma.workflow.findFirst({ where: { id, workspaceId: user.workspaceId }, select: { id: true } });
    if (!workflow) return errorResponse("Workflow not found", 404);
    const limit = Math.min(50, Math.max(1, Number(new URL(req.url).searchParams.get("limit")) || 20));
    const runs = await prisma.workflowRun.findMany({
      where: { workflowId: id, workspaceId: user.workspaceId },
      orderBy: { createdAt: "desc" },
      take: limit,
      include: { steps: true, approvals: true },
    });
    const people = await prisma.user.findMany({
      where: { id: { in: [...new Set(runs.map((r) => r.createdById).filter((x): x is string => Boolean(x)))] } },
      select: { id: true, name: true, email: true },
    });
    const name = new Map(people.map((p) => [p.id, p.name || p.email]));
    return successResponse({ runs: runs.map((r) => serializeRun(r, { createdByName: r.createdById ? name.get(r.createdById) ?? null : null })) });
  } catch (error) {
    return routeError(error, "GET /api/workflows/[id]/runs");
  }
}
