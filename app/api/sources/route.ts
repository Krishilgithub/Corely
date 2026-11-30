/**
 * GET /api/sources — the sources the caller may read, plus (for sources:manage) every
 * source in the workspace so it can be administered. Each row says what the caller may
 * do with it. Content access is decided per source: see lib/source-visibility.ts.
 * `config` is returned without secrets (app/api/sources/public-config.ts).
 */

import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import {
  canChangeSourceVisibility,
  canManageSource,
  canReadSource,
  readerOf,
  resolveSourceVisibility,
  sharedRoleIdsOf,
} from "@/lib/source-access";
import { publicSourceConfig } from "./public-config";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requirePermission(Permissions.SOURCES_READ);
    const reader = readerOf(user);

    const rows = await prisma.source.findMany({
      where: { workspaceId: user.workspaceId },
      select: {
        id: true,
        name: true,
        type: true,
        status: true,
        itemsIndexed: true,
        lastSyncedAt: true,
        errorMessage: true,
        createdAt: true,
        // Lets the page spot a sync that stopped reporting (the sync route treats 15 min as stale).
        updatedAt: true,
        config: true,
        userId: true,
        user: { select: { name: true, email: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    const sources = rows
      .map((s) => ({ s, canRead: canReadSource(reader, s), canManage: canManageSource(reader, s) }))
      // Someone who can neither read nor administer a source does not learn it exists.
      .filter(({ canRead, canManage }) => canRead || canManage)
      .map(({ s, canRead, canManage }) => {
        const { userId, user: owner, ...rest } = s;
        return {
          ...rest,
          // Settings only: webhook secrets and other tokens never leave the server.
          config: publicSourceConfig(s.config),
          visibility: resolveSourceVisibility(s),
          sharedRoleIds: sharedRoleIdsOf(s.config),
          ownerName: owner?.name || owner?.email || null,
          isOwner: userId === user.id,
          canRead,
          canManage,
          canChangeVisibility: canChangeSourceVisibility(reader, s),
        };
      });

    return successResponse({ sources });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("GET /api/sources error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
