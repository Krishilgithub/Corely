/**
 * POST /api/workflows/runs/:runId/cancel — stop a queued, running or waiting run (workflows:run).
 * A step already executing finishes, but nothing after it runs; pending approvals expire.
 */
import { requirePermission } from "@/lib/auth-server";
import { WorkflowPermissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { cancelRun } from "@/lib/workflows/engine";
import { routeError, UUID_RE } from "../../../schema";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  try {
    const user = await requirePermission(WorkflowPermissions.RUN);
    const { runId } = await params;
    if (!UUID_RE.test(runId)) return errorResponse("Run not found", 404);
    const run = await prisma.workflowRun.findFirst({ where: { id: runId, workspaceId: user.workspaceId }, select: { id: true, workflowId: true, status: true } });
    if (!run) return errorResponse("Run not found", 404);
    const ok = await cancelRun(run.id, user.workspaceId, `Canceled by ${user.name || user.email}`);
    if (!ok) return errorResponse(`This run already ${run.status === "succeeded" ? "finished" : run.status}.`, 409);
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "workflow.run_cancel",
      targetType: "workflow_run",
      targetId: run.id,
      details: "Canceled a workflow run",
      metadata: { workflowId: run.workflowId },
      request: req,
    });
    return successResponse({ canceled: true });
  } catch (error) {
    return routeError(error, "POST /api/workflows/runs/[runId]/cancel");
  }
}
