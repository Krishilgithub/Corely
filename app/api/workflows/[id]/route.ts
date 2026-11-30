/**
 * GET    /api/workflows/:id  — one workflow (workflows read).
 * PATCH  /api/workflows/:id  — edit, enable or disable (workflows:manage). Changing the trigger or the
 *                              steps makes the editor the owner: the workflow then runs as them.
 * DELETE /api/workflows/:id  — delete it with its runs and pending approvals (workflows:manage).
 */
import { requirePermission } from "@/lib/auth-server";
import { WorkflowPermissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { legacyTriggerColumns, readDefinition, readTrigger } from "@/lib/workflows/definition";
import { changesBehaviour, checkAutoApproval, checkSteps, initialsOf, workflowPatchSchema, WorkflowSaveError } from "@/lib/workflows/save";
import { computeNextRunAt, ensureSchedulerQueued } from "@/lib/workflows/triggers";
import { boundJson } from "@/lib/workflows/engine";
import { routeError, serializeWorkflow, UUID_RE } from "../schema";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Params) {
  try {
    const user = await requirePermission(WorkflowPermissions.READ);
    const { id } = await params;
    if (!UUID_RE.test(id)) return errorResponse("Workflow not found", 404);
    const wf = await prisma.workflow.findFirst({ where: { id, workspaceId: user.workspaceId } });
    if (!wf) return errorResponse("Workflow not found", 404);
    const owner = wf.createdById ? await prisma.user.findUnique({ where: { id: wf.createdById }, select: { name: true, email: true } }) : null;
    return successResponse({ workflow: serializeWorkflow(wf, { ownerName: owner ? owner.name || owner.email : wf.ownerName }) });
  } catch (error) {
    return routeError(error, "GET /api/workflows/[id]");
  }
}

export async function PATCH(req: Request, { params }: Params) {
  try {
    const user = await requirePermission(WorkflowPermissions.MANAGE);
    const { id } = await params;
    if (!UUID_RE.test(id)) return errorResponse("Workflow not found", 404);
    const parsed = workflowPatchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid workflow", 400);
    const patch = parsed.data;

    const existing = await prisma.workflow.findFirst({ where: { id, workspaceId: user.workspaceId } });
    if (!existing) return errorResponse("Workflow not found", 404);

    const definition = patch.definition ?? readDefinition(existing.definition);
    const trigger = patch.trigger ?? readTrigger(existing.trigger);
    const enabled = patch.enabled ?? existing.enabled;
    if (patch.definition) {
      checkSteps(patch.definition);
      checkAutoApproval(patch.definition, readDefinition(existing.definition), user);
    }
    if (enabled && definition.steps.length === 0) throw new WorkflowSaveError("Add at least one step before turning the workflow on.");

    const takeOwnership = changesBehaviour(existing, patch) && existing.createdById !== user.id;
    const nextRunAt = computeNextRunAt(trigger, enabled);
    const updated = await prisma.workflow.update({
      where: { id: existing.id },
      data: {
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.desc !== undefined ? { desc: patch.desc } : {}),
        ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
        ...(patch.trigger ? { trigger: patch.trigger, ...legacyTriggerColumns(patch.trigger) } : {}),
        ...(patch.definition ? { definition: boundJson(patch.definition) } : {}),
        enabled,
        status: enabled ? "Active" : existing.enabled || existing.status === "Inactive" ? "Inactive" : "Draft",
        nextRunAt,
        iconBg: "",
        iconCol: "",
        ownerBg: "",
        ...(takeOwnership || !existing.createdById
          ? { createdById: user.id, ownerName: user.name || user.email, owner: initialsOf(user.name, user.email) }
          : {}),
      },
    });
    if (nextRunAt) await ensureSchedulerQueued(nextRunAt);

    const enabledChanged = patch.enabled !== undefined && patch.enabled !== existing.enabled;
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: enabledChanged ? (enabled ? "workflow.enable" : "workflow.disable") : "workflow.update",
      targetType: "workflow",
      targetId: id,
      details: `${enabledChanged ? (enabled ? "Turned on" : "Turned off") : "Updated"} workflow "${updated.title}"${takeOwnership ? " and became its owner" : ""}`,
      metadata: { fields: Object.keys(patch), ownerChanged: takeOwnership, previousOwnerId: takeOwnership ? existing.createdById : undefined },
      request: req,
    });
    const owner = updated.createdById ? await prisma.user.findUnique({ where: { id: updated.createdById }, select: { name: true, email: true } }) : null;
    return successResponse({ workflow: serializeWorkflow(updated, { ownerName: owner ? owner.name || owner.email : updated.ownerName }), ownerChanged: takeOwnership });
  } catch (error) {
    return routeError(error, "PATCH /api/workflows/[id]");
  }
}

export async function DELETE(req: Request, { params }: Params) {
  try {
    const user = await requirePermission(WorkflowPermissions.MANAGE);
    const { id } = await params;
    if (!UUID_RE.test(id)) return errorResponse("Workflow not found", 404);
    const existing = await prisma.workflow.findFirst({ where: { id, workspaceId: user.workspaceId }, select: { id: true, title: true } });
    if (!existing) return errorResponse("Workflow not found", 404);
    await prisma.workflow.delete({ where: { id: existing.id } });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "workflow.delete",
      targetType: "workflow",
      targetId: id,
      details: `Deleted workflow "${existing.title}"`,
      request: req,
    });
    return successResponse({ success: true });
  } catch (error) {
    return routeError(error, "DELETE /api/workflows/[id]");
  }
}
