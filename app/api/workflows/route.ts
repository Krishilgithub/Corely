/**
 * GET  /api/workflows  — workflows of the active workspace, recent activity, and what the caller may do.
 * POST /api/workflows  — create a workflow (workflows:manage). The creator owns it: it runs as them.
 */
import { requirePermission } from "@/lib/auth-server";
import { hasPermission, WorkflowPermissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { legacyTriggerColumns } from "@/lib/workflows/definition";
import { boundJson } from "@/lib/workflows/engine";
import { checkAutoApproval, checkSteps, initialsOf, workflowBodySchema, WorkflowSaveError } from "@/lib/workflows/save";
import { computeNextRunAt, ensureSchedulerQueued } from "@/lib/workflows/triggers";
import { routeError, serializeWorkflow } from "./schema";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requirePermission(WorkflowPermissions.READ);
    const workflows = await prisma.workflow.findMany({ where: { workspaceId: user.workspaceId }, orderBy: { createdAt: "desc" } });
    const ownerIds = [...new Set(workflows.map((w) => w.createdById).filter((id): id is string => Boolean(id)))];
    const [owners, lastRuns, activities] = await Promise.all([
      prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, name: true, email: true } }),
      workflows.length
        ? prisma.workflowRun.findMany({
            where: { workspaceId: user.workspaceId, workflowId: { in: workflows.map((w) => w.id) } },
            orderBy: { createdAt: "desc" },
            distinct: ["workflowId"],
            select: { workflowId: true, status: true, createdAt: true },
          })
        : Promise.resolve([]),
      prisma.workflowRun.findMany({
        where: { workspaceId: user.workspaceId },
        orderBy: { createdAt: "desc" },
        take: 15,
        select: { id: true, workflowId: true, status: true, trigger: true, createdAt: true, finishedAt: true, workflow: { select: { title: true } } },
      }),
    ]);
    const ownerName = new Map(owners.map((o) => [o.id, o.name || o.email]));
    const last = new Map(lastRuns.map((r) => [r.workflowId, r]));
    const perms = user.workspaceRole?.permissions;
    return successResponse({
      workflows: workflows.map((w) =>
        serializeWorkflow(w, {
          ownerName: w.createdById ? ownerName.get(w.createdById) ?? w.ownerName : w.ownerName,
          lastRunStatus: last.get(w.id)?.status ?? null,
          lastRunAt: last.get(w.id)?.createdAt ?? null,
        })
      ),
      recentRuns: activities.map((r) => ({
        id: r.id,
        workflowId: r.workflowId,
        workflowTitle: r.workflow.title,
        status: r.status,
        trigger: r.trigger,
        createdAt: r.createdAt.toISOString(),
        finishedAt: r.finishedAt?.toISOString() ?? null,
      })),
      permissions: {
        manage: hasPermission(perms, WorkflowPermissions.MANAGE),
        run: hasPermission(perms, WorkflowPermissions.RUN),
        approve: hasPermission(perms, WorkflowPermissions.APPROVE),
        autoApprove: hasPermission(perms, WorkflowPermissions.AUTO_APPROVE),
      },
      currentUserId: user.id,
    });
  } catch (error) {
    return routeError(error, "GET /api/workflows");
  }
}

export async function POST(req: Request) {
  try {
    const user = await requirePermission(WorkflowPermissions.MANAGE);
    const parsed = workflowBodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid workflow", 400);
    const data = parsed.data;
    checkSteps(data.definition);
    checkAutoApproval(data.definition, null, user);
    if (data.enabled && data.definition.steps.length === 0) throw new WorkflowSaveError("Add at least one step before turning the workflow on.");

    const ownerName = user.name || user.email;
    const nextRunAt = computeNextRunAt(data.trigger, data.enabled);
    const workflow = await prisma.workflow.create({
      data: {
        workspaceId: user.workspaceId,
        title: data.title,
        desc: data.desc,
        icon: data.icon,
        iconBg: "",
        iconCol: "",
        ...legacyTriggerColumns(data.trigger),
        triggerDesc: "",
        status: data.enabled ? "Active" : "Draft",
        owner: initialsOf(user.name, user.email),
        ownerBg: "",
        ownerName,
        trigger: data.trigger,
        definition: boundJson(data.definition),
        enabled: data.enabled,
        nextRunAt,
        createdById: user.id,
      },
    });
    if (nextRunAt) await ensureSchedulerQueued(nextRunAt);

    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "workflow.create",
      targetType: "workflow",
      targetId: workflow.id,
      details: `Created workflow "${workflow.title}" (${data.trigger.type}, ${data.definition.steps.length} steps${data.enabled ? ", on" : ""})`,
      metadata: { trigger: data.trigger.type, steps: data.definition.steps.map((s) => s.type), enabled: data.enabled },
      request: req,
    });
    return successResponse({ workflow: serializeWorkflow(workflow, { ownerName }) });
  } catch (error) {
    return routeError(error, "POST /api/workflows");
  }
}
