/**
 * GET /api/workflows/:id/runs?limit=&offset= — run history with step details and errors (workflows read).
 * Newest first; `total` counts every run so the Run history dialog can page through them.
 */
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
    const search = new URL(req.url).searchParams;
    const limit = Math.min(50, Math.max(1, Number(search.get("limit")) || 20));
    const offset = Math.max(0, Math.floor(Number(search.get("offset")) || 0));
    const where = { workflowId: id, workspaceId: user.workspaceId };
    const [runs, total] = await Promise.all([
      prisma.workflowRun.findMany({ where, orderBy: { createdAt: "desc" }, take: limit, skip: offset, include: { steps: true, approvals: true } }),
      prisma.workflowRun.count({ where }),
    ]);
    const people = await prisma.user.findMany({
      where: { id: { in: [...new Set(runs.map((r) => r.createdById).filter((x): x is string => Boolean(x)))] } },
      select: { id: true, name: true, email: true },
    });
    const name = new Map(people.map((p) => [p.id, p.name || p.email]));
    return successResponse({ runs: runs.map((r) => serializeRun(r, { createdByName: r.createdById ? name.get(r.createdById) ?? null : null })), total });
  } catch (error) {
    return routeError(error, "GET /api/workflows/[id]/runs");
  }
}
