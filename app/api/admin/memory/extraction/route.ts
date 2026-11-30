import { NextRequest } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth-server";
import { FeaturePermissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { setExtraction } from "@/lib/memory/admin";
import { adminMemoryError, targetSchema } from "../shared";

export const dynamic = "force-dynamic";

const bodySchema = z.intersection(targetSchema, z.object({ enabled: z.boolean() }));

/**
 * PUT /api/admin/memory/extraction { sourceId | documentId, enabled } — stop or resume automatic
 * memory extraction for a source or one document (memory:manage). Nothing already remembered changes.
 */
export async function PUT(request: NextRequest) {
  try {
    const user = await requirePermission(FeaturePermissions.MEMORY_MANAGE);
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Send a sourceId or a documentId, and enabled", 400);
    const { enabled, ...target } = parsed.data;

    const result = await setExtraction(user, target, enabled);
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: enabled ? "memory.extraction_resume" : "memory.extraction_stop",
      targetType: result.documentId ? "document" : "source",
      targetId: result.documentId ?? result.sourceId,
      details: JSON.stringify({ sourceId: result.sourceId }),
      request,
    });
    return successResponse(result);
  } catch (error) {
    return adminMemoryError(error, "PUT /api/admin/memory/extraction");
  }
}
