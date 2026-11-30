/**
 * POST /api/workflows/:id/run — run a workflow now (workflows:run), e.g. the builder's "Test run".
 * Works whether or not the workflow is turned on. The run executes as the workflow's owner; only the
 * owner may pass input values (`{{ trigger.* }}`), so nobody else can steer what it reads.
 * Steps that need approval still wait in the Approvals inbox.
 */
import { z } from "zod";
import { requirePermission } from "@/lib/auth-server";
import { WorkflowPermissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { startRun } from "@/lib/workflows/engine";
import { kickInline } from "@/lib/workflows/approvals";
import { routeError, UUID_RE } from "../../schema";

export const dynamic = "force-dynamic";

const bodySchema = z
  .object({ input: z.record(z.string().regex(/^[A-Za-z_][\w]{0,39}$/), z.string().max(4000)).optional() })
  .default({});

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requirePermission(WorkflowPermissions.RUN);
    const { id } = await params;
    if (!UUID_RE.test(id)) return errorResponse("Workflow not found", 404);
    const raw = await req.text();
    const parsed = bodySchema.safeParse(raw ? JSON.parse(raw) : {});
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid input", 400);

    const workflow = await prisma.workflow.findFirst({ where: { id, workspaceId: user.workspaceId }, select: { id: true, title: true, createdById: true } });
    if (!workflow) return errorResponse("Workflow not found", 404);
    const input = parsed.data.input ?? {};
    if (Object.keys(input).length > 0 && workflow.createdById !== user.id) {
      return errorResponse("Only the workflow's owner can start it with input values.", 403);
    }

    const run = await startRun({ workspaceId: user.workspaceId, workflowId: id, trigger: "manual", input: { ...input, startedBy: user.name || user.email }, createdById: user.id });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "workflow.run",
      targetType: "workflow",
      targetId: id,
      details: `Started workflow "${workflow.title}" by hand`,
      metadata: { runId: run.id },
      request: req,
    });
    await kickInline(run.jobId);
    return successResponse({ run: { id: run.id, status: run.status, workflowId: id } }, 202);
  } catch (error) {
    if (error instanceof SyntaxError) return errorResponse("Invalid JSON", 400);
    return routeError(error, "POST /api/workflows/[id]/run");
  }
}
