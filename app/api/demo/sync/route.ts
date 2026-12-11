/** POST /api/demo/sync — in a demo workspace, sync every source again (sample data, no OAuth). */
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { isDemoWorkspace } from "@/lib/demo";
import { demoRouteError, startDemoSyncs } from "@/lib/demo/start";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST() {
  try {
    const user = await requirePermission(Permissions.SOURCES_WRITE);
    if (!(await isDemoWorkspace(user.workspaceId))) return errorResponse("This only works in a demo workspace.", 400);
    const sources = await prisma.source.findMany({ where: { workspaceId: user.workspaceId }, select: { id: true, workspaceId: true } });
    const started = await startDemoSyncs(sources);
    return successResponse({ started }, 202);
  } catch (error) {
    return demoRouteError(error, "POST /api/demo/sync");
  }
}
