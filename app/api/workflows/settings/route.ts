/**
 * GET /api/workflows/settings — the HTTP allow-list for the http.request step (workflows read).
 * PUT /api/workflows/settings — replace the workspace's allow-list (settings:manage).
 * Hosts from the WORKFLOW_HTTP_ALLOWED_HOSTS env var are always allowed and shown read-only.
 */
import { z } from "zod";
import { requirePermission } from "@/lib/auth-server";
import { WorkflowPermissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { parseAllowedHosts } from "@/lib/actions/ssrf";
import { allowedHostsFor, HTTP_ALLOWLIST_SETTING } from "@/lib/actions/providers/http";
import { routeError } from "../schema";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ httpAllowedHosts: z.array(z.string().trim().max(253)).max(50) });

export async function GET() {
  try {
    const user = await requirePermission(WorkflowPermissions.READ);
    const hosts = await allowedHostsFor(user.workspaceId);
    return successResponse({ httpAllowedHosts: hosts.workspace, envAllowedHosts: hosts.env });
  } catch (error) {
    return routeError(error, "GET /api/workflows/settings");
  }
}

export async function PUT(req: Request) {
  try {
    const user = await requirePermission(WorkflowPermissions.AUTO_APPROVE);
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return errorResponse("Send httpAllowedHosts as a list of host names.", 400);
    const hosts = parseAllowedHosts(parsed.data.httpAllowedHosts);
    const rejected = parsed.data.httpAllowedHosts.filter((h) => h && !hosts.includes(h.toLowerCase().replace(/\.$/, "")));
    if (rejected.length) return errorResponse(`Not a valid host name: ${rejected[0]}. Use api.example.com or *.example.com.`, 400);
    // jsonb_set touches only our key, so a concurrent change to other settings isn't lost.
    await prisma.$executeRaw`UPDATE workspaces
       SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), ${[HTTP_ALLOWLIST_SETTING]}::text[], ${JSON.stringify(hosts)}::jsonb, true),
           updated_at = timezone('utc', now())
     WHERE id = ${user.workspaceId}::uuid`;
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "workflow.http_allowlist_update",
      targetType: "workspace",
      targetId: user.workspaceId,
      details: `HTTP allow-list for workflows set to ${hosts.length} host(s)`,
      metadata: { hosts },
      request: req,
    });
    return successResponse({ httpAllowedHosts: hosts });
  } catch (error) {
    return routeError(error, "PUT /api/workflows/settings");
  }
}
