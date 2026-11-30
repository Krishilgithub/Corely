import { NextRequest } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth-server";
import { FeaturePermissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { deleteMemoriesAsAdmin, MAX_BULK, setStatusAsAdmin } from "@/lib/memory/admin";
import { adminMemoryError, uuid } from "../shared";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  action: z.enum(["archive", "restore", "delete"]),
  ids: z.array(uuid).min(1, "Select at least one memory").max(MAX_BULK, `Select at most ${MAX_BULK} memories at a time`),
});

/**
 * POST /api/admin/memory/bulk { action: archive | restore | delete, ids } — acts on selected rows
 * (memory:manage). Ids the admin may not govern (other people's private memories, other workspaces)
 * are skipped and counted.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(FeaturePermissions.MEMORY_MANAGE);
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid payload", 400);
    const { action, ids } = parsed.data;

    if (action === "delete") {
      const { deleted, skipped } = await deleteMemoriesAsAdmin(user, ids);
      await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "memory.bulk_delete", targetType: "memory", details: JSON.stringify({ requested: ids.length, deleted, skipped }), request });
      return successResponse({ action, count: deleted, skipped });
    }
    const status = action === "archive" ? "archived" : "active";
    const { updated, skipped } = await setStatusAsAdmin(user, ids, status);
    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: `memory.bulk_${action}`, targetType: "memory", details: JSON.stringify({ requested: ids.length, updated, skipped }), request });
    return successResponse({ action, count: updated, skipped });
  } catch (error) {
    return adminMemoryError(error, "POST /api/admin/memory/bulk");
  }
}
