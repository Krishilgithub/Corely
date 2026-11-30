/**
 * POST /api/sources/[sourceId]/config
 * Saves source settings: who can see the source and, for Google Drive and GitHub, the
 * sync scope (folderIds/folderNames, selectedRepos).
 *
 *   permissions:   "everyone" | "roles" | "private"   ("admins" is the legacy name of "private")
 *   sharedRoleIds: role ids of this workspace, used when permissions is "roles"
 *
 * Only the fields sent are changed. A scope change resets the status to idle so a new sync
 * can run; a visibility-only change leaves the sync state alone.
 * Needs sources:write and the right to manage the source (its owner, or sources:manage).
 * Only the owner may share a personal source such as a mailbox.
 */

import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { canChangeSourceVisibility, getSourceForUser, readerOf, resolveSourceVisibility, sharedRoleIdsOf } from "@/lib/source-access";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

const configSchema = z.object({
  folderIds: z.array(z.string().max(200)).max(500).nullable().optional(),
  folderNames: z.array(z.string().max(500)).max(500).nullable().optional(),
  selectedRepos: z.array(z.string().max(300)).max(500).optional(),
  permissions: z.enum(["everyone", "roles", "private", "admins"]).optional(),
  sharedRoleIds: z.array(z.string().uuid()).max(50).optional(),
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  try {
    const user = await requirePermission(Permissions.SOURCES_WRITE);
    const { sourceId } = await params;

    const parsed = configSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return errorResponse(parsed.error.issues[0]?.message || "Invalid settings", 400);
    }
    const { folderIds, folderNames, selectedRepos, sharedRoleIds } = parsed.data;
    const permissions = parsed.data.permissions === "admins" ? "private" : parsed.data.permissions;

    const access = await getSourceForUser(user, sourceId);
    if (!access || (!access.canRead && !access.canManage)) return errorResponse("Source not found", 404);
    if (!access.canManage) return errorResponse("Only the person who connected this source or a source admin can change it", 403);
    const { source } = access;

    const visibilityChange = permissions !== undefined || sharedRoleIds !== undefined;
    if (visibilityChange && !canChangeSourceVisibility(readerOf(user), source)) {
      return errorResponse("Only the person who connected this source can change who sees it", 403);
    }

    const currentConfig = (source.config as Record<string, unknown>) || {};
    const nextVisibility = permissions ?? resolveSourceVisibility(source);
    const nextRoleIds = Array.from(new Set(sharedRoleIds ?? sharedRoleIdsOf(currentConfig)));
    if (visibilityChange && nextVisibility === "roles") {
      if (nextRoleIds.length === 0) return errorResponse("Pick at least one role to share this source with", 400);
      // Roles must belong to this workspace.
      const found = await prisma.workspaceRole.count({ where: { id: { in: nextRoleIds }, workspaceId: user.workspaceId } });
      if (found !== nextRoleIds.length) return errorResponse("Some of those roles are not in this workspace", 400);
    }

    const scopeChanged = folderIds !== undefined || selectedRepos !== undefined;
    const updatedConfig: Record<string, unknown> = {
      ...currentConfig,
      ...(folderIds !== undefined && { folderIds }),
      ...(folderNames !== undefined && { folderNames }),
      ...(selectedRepos !== undefined && { selectedRepos }),
    };
    if (visibilityChange) {
      updatedConfig.permissions = nextVisibility;
      if (nextVisibility === "roles") updatedConfig.sharedRoleIds = nextRoleIds;
      else delete updatedConfig.sharedRoleIds;
    }

    // An empty folder list means "sync the entire drive". Only touch the folder
    // fields when the caller sent a folder list, so a visibility-only save keeps them.
    if (folderIds !== undefined && (!folderIds || folderIds.length === 0)) {
      delete updatedConfig.folderIds;
      delete updatedConfig.folderNames;
      // also clear legacy fields just in case
      delete updatedConfig.folderId;
      delete updatedConfig.folderName;
    }

    const updatedSource = await prisma.source.update({
      where: { id: source.id },
      data: {
        config: updatedConfig as Prisma.InputJsonObject,
        // Reset to idle when the scope changed so the user can review and sync with the new config.
        ...(scopeChanged && { status: "idle", errorMessage: null }),
      },
      select: { id: true, name: true, type: true, status: true, config: true },
    });

    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: visibilityChange ? "source.share" : "source.update",
      targetType: "source",
      targetId: source.id,
      details: JSON.stringify({
        name: source.name,
        ...(visibilityChange ? { visibility: nextVisibility, roles: nextVisibility === "roles" ? nextRoleIds.length : 0 } : {}),
        ...(scopeChanged ? { scopeChanged: true } : {}),
      }),
      request,
    });
    return successResponse({
      ...updatedSource,
      visibility: resolveSourceVisibility(updatedSource),
      sharedRoleIds: sharedRoleIdsOf(updatedSource.config),
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("[Save Config] Error saving configuration:", error);
    return errorResponse("Failed to save configuration", 500);
  }
}
