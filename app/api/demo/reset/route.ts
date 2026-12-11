/**
 * POST /api/demo/reset — in a demo workspace, remove everything (sources, documents, memory,
 * insights, automations, runs, approvals) and seed the sample company again, then start syncing.
 */
import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { isDemoWorkspace, resetDemoWorkspace } from "@/lib/demo";
import { demoRouteError, startDemoSyncs } from "@/lib/demo/start";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.SETTINGS_MANAGE);
    if (!(await isDemoWorkspace(user.workspaceId))) return errorResponse("Only a demo workspace can be reset.", 400);
    const limited = await rateLimit({ key: `demo:reset:${user.id}`, limit: 10, windowSec: 600 });
    if (!limited.success) return errorResponse("The demo was reset several times just now. Wait a moment.", 429);

    const { sources } = await resetDemoWorkspace(user.workspaceId, { id: user.id, name: user.name, email: user.email });
    await startDemoSyncs(sources);
    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "workspace.update", details: "Reset the demo workspace", request });
    return successResponse({ reset: true });
  } catch (error) {
    return demoRouteError(error, "POST /api/demo/reset");
  }
}
