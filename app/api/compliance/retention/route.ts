import { NextRequest } from "next/server";
import { auth, requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { authFailure } from "@/lib/compliance/http";
import { RETENTION_LIMITS, readRetention, retentionSchema, saveRetention } from "@/lib/compliance/retention";

export const dynamic = "force-dynamic";

/** GET: the workspace's retention settings (any member may see what is kept and for how long). */
export async function GET() {
  try {
    const { user } = await auth();
    const ws = await prisma.workspace.findUnique({ where: { id: user.workspaceId }, select: { settings: true } });
    return successResponse({ retention: readRetention(ws?.settings), limits: RETENTION_LIMITS });
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    console.error("GET /api/compliance/retention error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}

/** PUT (settings:manage): { chatHistoryDays, auditLogDays, disconnectedSourceDocumentsDays } — numbers of days or null. */
export async function PUT(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.SETTINGS_MANAGE);
    const parsed = retentionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Invalid retention settings", 400);
    const ws = await prisma.workspace.findUnique({ where: { id: user.workspaceId }, select: { settings: true } });
    const before = readRetention(ws?.settings);
    await saveRetention(user.workspaceId, parsed.data);
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "retention.update",
      targetType: "workspace",
      targetId: user.workspaceId,
      details: JSON.stringify({ before, after: parsed.data }),
      request,
    });
    return successResponse({ retention: parsed.data });
  } catch (error) {
    const denied = authFailure(error, "Only workspace admins can change retention.");
    if (denied) return denied;
    console.error("PUT /api/compliance/retention error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
