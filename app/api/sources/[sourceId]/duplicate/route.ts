import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getSourceForUser } from "@/lib/source-access";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  try {
    // Making a copy creates a new source, so it needs write access.
    const user = await requirePermission(Permissions.SOURCES_WRITE);
    const { sourceId } = await params;

    // Only sources the caller may read can be copied. The copy carries settings, never tokens.
    const access = await getSourceForUser(user, sourceId);
    if (!access || !access.canRead) {
      return errorResponse("Source not found", 404);
    }
    const existingSource = access.source;

    // Parse the existing config and remove any specific folderId so the user can configure a new one
    let newConfig = {};
    if (existingSource.config && typeof existingSource.config === 'object') {
      newConfig = { ...existingSource.config };
      // Remove folderId so the new source forces folder selection
      if ('folderId' in newConfig) {
        delete (newConfig as Record<string, unknown>).folderId;
      }
      if ('folderIds' in newConfig) {
        delete (newConfig as Record<string, unknown>).folderIds;
      }
      if ('folderNames' in newConfig) {
        delete (newConfig as Record<string, unknown>).folderNames;
      }
    }

    const newSource = await prisma.source.create({
      data: {
        workspaceId: user.workspaceId,
        userId: user.id,
        type: existingSource.type,
        name: `${existingSource.name} (Copy)`,
        status: "idle",
        config: newConfig,
      },
      select: { id: true, name: true, type: true, status: true, config: true, createdAt: true, updatedAt: true },
    });

    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "source.duplicate",
      targetType: "source",
      targetId: newSource.id,
      details: JSON.stringify({ name: newSource.name, fromSourceId: existingSource.id }),
      request,
    });
    return successResponse(newSource);
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("POST /api/sources/[sourceId]/duplicate error:", error);
    return errorResponse("Failed to duplicate source", 500);
  }
}
