import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { projectRouteError, getWorkspaceProject } from "@/lib/projects";
import { generateProjectSummary } from "@/lib/memory/project-summary";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

// GET /api/projects/:id/refresh/summary — the generated project summary and when it was written.
export async function GET(_req: Request, { params }: Ctx) {
  try {
    const user = await requirePermission(Permissions.PROJECTS_READ);
    const { id } = await params;
    const project = await getWorkspaceProject(id, user.workspaceId);
    return successResponse({ summary: project.summary, summaryAt: project.summaryAt });
  } catch (error) {
    return projectRouteError(error, "GET /api/projects/[id]/refresh/summary");
  }
}

// POST /api/projects/:id/refresh/summary — write the summary again now (it also refreshes on its own
// when the project's documents change).
export async function POST(req: Request, { params }: Ctx) {
  try {
    const user = await requirePermission(Permissions.PROJECTS_MANAGE);
    const { id } = await params;
    await getWorkspaceProject(id, user.workspaceId);
    const result = await generateProjectSummary(id);
    if (result.status === "skipped") return errorResponse(`Couldn't write a summary: ${result.reason}.`, 409);
    const project = await getWorkspaceProject(id, user.workspaceId);
    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "project.summary_refresh", targetType: "project", targetId: id, details: JSON.stringify({}), request: req });
    return successResponse({ summary: project.summary, summaryAt: project.summaryAt });
  } catch (error) {
    return projectRouteError(error, "POST /api/projects/[id]/refresh/summary");
  }
}
