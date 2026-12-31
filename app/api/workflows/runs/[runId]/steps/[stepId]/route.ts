/**
 * POST /api/workflows/runs/:runId/steps/:stepId — resolve a step that needs attention (workflows:run).
 * Body: { "resolution": "done" | "retry" }.
 *
 * A step needs attention when Noviant called an outside tool but can't tell whether the call worked
 * (the worker stopped mid-call, a timeout, a dropped connection). Noviant never repeats such a call on
 * its own (at most once, lib/actions/idempotency.ts). After checking the tool, a person either marks
 * the step as done (the run continues with the next step) or retries it (it runs again; a step that
 * needs approval asks for approval again).
 */
import { z } from "zod";
import { requirePermission } from "@/lib/auth-server";
import { WorkflowPermissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { resolveStepAttention, StepAttentionError } from "@/lib/workflows/engine";
import { kickInline } from "@/lib/workflows/approvals";
import { routeError, UUID_RE } from "../../../../schema";

export const dynamic = "force-dynamic";

const Body = z.object({ resolution: z.enum(["done", "retry"]) });

export async function POST(req: Request, { params }: { params: Promise<{ runId: string; stepId: string }> }) {
  try {
    const user = await requirePermission(WorkflowPermissions.RUN);
    const { runId, stepId } = await params;
    if (!UUID_RE.test(runId) || !UUID_RE.test(stepId)) return errorResponse("Step not found", 404);
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return errorResponse('Send { "resolution": "done" } or { "resolution": "retry" }.', 400);
    const { jobId } = await resolveStepAttention({ workspaceId: user.workspaceId, runId, stepId, resolution: parsed.data.resolution, user });
    await kickInline(jobId);
    return successResponse({ resolved: parsed.data.resolution });
  } catch (error) {
    if (error instanceof StepAttentionError) return errorResponse(error.message, error.status);
    return routeError(error, "POST /api/workflows/runs/[runId]/steps/[stepId]");
  }
}
