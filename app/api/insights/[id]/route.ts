import { NextRequest } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth-server";
import { Permissions, hasPermission } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getDocumentAccessContext } from "@/lib/document-access";
import { listInsightsFor, setDismissed, setResolved } from "@/lib/insights/store";
import { logAudit } from "@/lib/audit";
import { insightRouteError } from "../_errors";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const bodySchema = z.object({ action: z.enum(["dismiss", "undismiss", "resolve", "reopen"]) });

/**
 * POST /api/insights/:id { action }
 *   dismiss / undismiss  hide or show it again for yourself (insights:read)
 *   resolve / reopen     mark it handled for the whole workspace (insights:write)
 * Only insights the caller can see (evidence they may open) can be changed.
 */
export async function POST(request: NextRequest, { params }: Ctx) {
  try {
    const user = await requirePermission(Permissions.INSIGHTS_READ);
    const { id } = await params;
    if (!z.string().uuid().safeParse(id).success) return errorResponse("Insight not found", 404);
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("action must be dismiss, undismiss, resolve or reopen", 400);
    const { action } = parsed.data;

    const ctx = await getDocumentAccessContext(user);
    const visible = await listInsightsFor(ctx, { status: "all", includeDismissed: true, limit: 200 });
    if (!visible.some((i) => i.id === id)) return errorResponse("Insight not found", 404);

    if (action === "resolve" || action === "reopen") {
      if (!hasPermission(user.workspaceRole?.permissions, Permissions.INSIGHTS_WRITE)) return errorResponse("Forbidden", 403);
      await setResolved(user.workspaceId, id, action === "resolve");
      await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: `insight.${action}`, targetType: "insight", targetId: id, details: JSON.stringify({}), request });
    } else {
      await setDismissed(user.workspaceId, id, user.id, action === "dismiss");
    }
    return successResponse({ id, action });
  } catch (error) {
    return insightRouteError(error, "POST /api/insights/[id]");
  }
}
