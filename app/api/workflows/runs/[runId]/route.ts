/** GET /api/workflows/runs/:runId — one run with its steps (workflows read). */
import { requirePermission } from "@/lib/auth-server";
import { WorkflowPermissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { routeError, serializeRun, UUID_RE } from "../../schema";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ runId: string }> }) {
  try {
    const user = await requirePermission(WorkflowPermissions.READ);
    const { runId } = await params;
    if (!UUID_RE.test(runId)) return errorResponse("Run not found", 404);
    const run = await prisma.workflowRun.findFirst({ where: { id: runId, workspaceId: user.workspaceId }, include: { steps: true, approvals: true } });
    if (!run) return errorResponse("Run not found", 404);
    return successResponse({ run: serializeRun(run) });
  } catch (error) {
    return routeError(error, "GET /api/workflows/runs/[runId]");
  }
}
