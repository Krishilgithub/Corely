import { NextRequest } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth-server";
import { FeaturePermissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { forgetLearnedFrom } from "@/lib/memory/admin";
import { adminMemoryError, targetSchema } from "../shared";

export const dynamic = "force-dynamic";

const bodySchema = z.intersection(targetSchema, z.object({ stopFuture: z.boolean().optional() }));

/**
 * POST /api/admin/memory/forget { sourceId | documentId, stopFuture? } — "Forget everything learned
 * from …": deletes every memory Noviant extracted from that source or document (memories people wrote
 * stay). stopFuture also turns automatic extraction off for it.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(FeaturePermissions.MEMORY_MANAGE);
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("Send a sourceId or a documentId", 400);
    const { stopFuture, ...target } = parsed.data;

    const result = await forgetLearnedFrom(user, target, { stopFuture });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "memory.forget_source",
      targetType: result.documentId ? "document" : "source",
      targetId: result.documentId ?? result.sourceId,
      details: JSON.stringify({ deleted: result.deleted, stopFuture: result.stopped, sourceId: result.sourceId }),
      request,
    });
    return successResponse(result);
  } catch (error) {
    return adminMemoryError(error, "POST /api/admin/memory/forget");
  }
}
