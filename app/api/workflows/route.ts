/**
 * GET  /api/workflows  — workflows of the active workspace, recent activity, and what the caller may do.
 * POST /api/workflows  — create a workflow (workflows:manage). The creator owns it: it runs as them.
 */
import { requirePermission } from "@/lib/auth-server";
import { hasPermission, WorkflowPermissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { legacyTriggerColumns, readDefinition } from "@/lib/workflows/definition";
import { minutesPerRun } from "@/lib/workflows/impact";
import { getAction } from "@/lib/actions/registry";
import { boundJson } from "@/lib/workflows/engine";
import { checkAutoApproval, checkSteps, initialsOf, workflowBodySchema, WorkflowSaveError } from "@/lib/workflows/save";
import { computeNextRunAt, ensureSchedulerQueued } from "@/lib/workflows/triggers";
import { routeError, serializeWorkflow } from "./schema";

export const dynamic = "force-dynamic";

/** Window of the impact strip and each workflow's "saved" figure. */
const IMPACT_DAYS = 30;
/** Runs shown as dots on each row. */
const RECENT_DOTS = 10;

export async function GET() {
  try {
    const user = await requirePermission(WorkflowPermissions.READ);
    const workflows = await prisma.workflow.findMany({ where: { workspaceId: user.workspaceId }, orderBy: { createdAt: "desc" } });
    const ownerIds = [...new Set(workflows.map((w) => w.createdById).filter((id): id is string => Boolean(id)))];
    const since = new Date(Date.now() - IMPACT_DAYS * 86_400_000);
    const [owners, lastRuns, activities, runCounts, stepCounts] = await Promise.all([
      prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, name: true, email: true } }),
      // The last RECENT_DOTS runs of each workflow, newest first (the row's reliability dots and "last run").
      workflows.length
        ? prisma.$queryRaw<Array<{ id: string; workflow_id: string; status: string; created_at: Date; error: string | null }>>`
            SELECT id, workflow_id, status, created_at, error FROM (
              SELECT id, workflow_id, status, created_at, error,
                     row_number() OVER (PARTITION BY workflow_id ORDER BY created_at DESC) AS rn
              FROM workflow_runs WHERE workspace_id = ${user.workspaceId}::uuid
            ) t WHERE rn <= ${RECENT_DOTS} ORDER BY created_at DESC`
        : Promise.resolve([]),
      prisma.workflowRun.findMany({
        where: { workspaceId: user.workspaceId },
        orderBy: { createdAt: "desc" },
        take: 15,
        select: { id: true, workflowId: true, status: true, trigger: true, createdAt: true, finishedAt: true, workflow: { select: { title: true } } },
      }),
      prisma.workflowRun.groupBy({ by: ["workflowId", "status"], where: { workspaceId: user.workspaceId, createdAt: { gte: since } }, _count: { _all: true } }),
      prisma.workflowRunStep.groupBy({ by: ["type"], where: { status: "succeeded", run: { workspaceId: user.workspaceId, createdAt: { gte: since } } }, _count: { _all: true } }),
    ]);
    const ownerName = new Map(owners.map((o) => [o.id, o.name || o.email]));
    const recent = new Map<string, Array<{ id: string; status: string; at: string; error: string | null }>>();
    for (const r of lastRuns) {
      const list = recent.get(r.workflow_id) ?? [];
      list.push({ id: r.id, status: r.status, at: r.created_at.toISOString(), error: list.length === 0 && r.status === "failed" ? (r.error ?? "").slice(0, 300) || null : null });
      recent.set(r.workflow_id, list);
    }
    const counts = new Map<string, { runs: number; succeeded: number; failed: number }>();
    for (const row of runCounts) {
      const c = counts.get(row.workflowId) ?? { runs: 0, succeeded: 0, failed: 0 };
      c.runs += row._count._all;
      if (row.status === "succeeded") c.succeeded += row._count._all;
      if (row.status === "failed") c.failed += row._count._all;
      counts.set(row.workflowId, c);
    }
    const impact = { days: IMPACT_DAYS, runs: 0, succeeded: 0, failed: 0, actions: 0, minutesSaved: 0 };
    for (const row of stepCounts) if (getAction(row.type)?.external) impact.actions += row._count._all;
    const perWorkflow = new Map(
      workflows.map((w) => {
        const c = counts.get(w.id) ?? { runs: 0, succeeded: 0, failed: 0 };
        const perRun = minutesPerRun(readDefinition(w.definition));
        const minutesSaved = c.succeeded * perRun;
        impact.runs += c.runs;
        impact.succeeded += c.succeeded;
        impact.failed += c.failed;
        impact.minutesSaved += minutesSaved;
        return [w.id, { ...c, minutesSaved }];
      })
    );
    const perms = user.workspaceRole?.permissions;
    return successResponse({
      workflows: workflows.map((w) =>
        serializeWorkflow(w, {
          ownerName: w.createdById ? ownerName.get(w.createdById) ?? w.ownerName : w.ownerName,
          lastRunStatus: recent.get(w.id)?.[0]?.status ?? null,
          lastRunAt: recent.get(w.id)?.[0] ? new Date(recent.get(w.id)![0].at) : null,
          recentRuns: recent.get(w.id) ?? [],
          stats: perWorkflow.get(w.id),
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
      impact,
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
