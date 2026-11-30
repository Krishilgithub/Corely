import { NextRequest } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth-server";
import { FeaturePermissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { MEMORY_STATUSES } from "@/lib/memory/access";
import { deleteMemoriesAsAdmin, updateMemoryAsAdmin } from "@/lib/memory/admin";
import { adminMemoryError, uuid } from "../shared";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = z
  .object({
    title: z.string().trim().min(1, "Title is required").max(200).optional(),
    content: z.string().trim().min(1, "Content is required").max(5000).optional(),
    category: z.string().trim().min(1).max(40).regex(/^[a-z_]+$/, "Unknown category").optional(),
    topic: z.string().trim().max(60).nullable().optional(),
    status: z.enum(MEMORY_STATUSES).optional(),
    supersededBy: uuid.nullable().optional(),
    projectId: uuid.nullable().optional(),
  })
  .strict();

/**
 * PATCH /api/admin/memory/:id — an admin corrects a memory (memory:manage). Text changes re-embed it;
 * the row is stamped editedById/editedAt, so automatic re-extraction never overwrites or supersedes it.
 * Memories from documents the admin can't open accept status changes only (403 otherwise).
 */
export async function PATCH(request: NextRequest, { params }: Ctx) {
  try {
    const user = await requirePermission(FeaturePermissions.MEMORY_MANAGE);
    const { id } = await params;
    if (!uuid.safeParse(id).success) return errorResponse("Memory not found", 404);
    const parsed = patchSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid payload", 400);

    const result = await updateMemoryAsAdmin(user, id, parsed.data);
    if (result.changed.length) {
      await logAudit({
        workspaceId: user.workspaceId,
        userId: user.id,
        action: "memory.update",
        targetType: "memory",
        targetId: id,
        // Field names and status values only, never the text.
        details: JSON.stringify({ via: "admin", fields: result.changed, status: result.statusFrom !== result.statusTo ? { from: result.statusFrom, to: result.statusTo } : undefined }),
        request,
      });
    }
    return successResponse(result);
  } catch (error) {
    return adminMemoryError(error, "PATCH /api/admin/memory/[id]");
  }
}

/** DELETE /api/admin/memory/:id — deletes one memory the admin may govern (404 for others' private ones). */
export async function DELETE(request: NextRequest, { params }: Ctx) {
  try {
    const user = await requirePermission(FeaturePermissions.MEMORY_MANAGE);
    const { id } = await params;
    if (!uuid.safeParse(id).success) return errorResponse("Memory not found", 404);
    const { deleted } = await deleteMemoriesAsAdmin(user, [id]);
    if (!deleted) return errorResponse("Memory not found", 404);
    await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "memory.delete", targetType: "memory", targetId: id, details: JSON.stringify({ via: "admin" }), request });
    return successResponse({ deleted });
  } catch (error) {
    return adminMemoryError(error, "DELETE /api/admin/memory/[id]");
  }
}
