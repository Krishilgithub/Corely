/**
 * GET /api/sources/[sourceId]/status
 * The current sync status of a source: the source fields, its schedule, the latest SyncRun and the
 * sync job that is queued or running for it (if any).
 */

import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getSourceForUser } from "@/lib/source-access";
import { sourceSyncDedupeKey } from "@/lib/jobs/source-sync";
import { publicSourceConfig } from "../../public-config";

export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  try {
    const user = await requirePermission(Permissions.SOURCES_READ);
    const { sourceId } = await params;

    // The caller must be able to see the source (workspace + visibility). Otherwise it does not exist.
    const access = await getSourceForUser(user, sourceId);
    if (!access || !access.canRead) return errorResponse("Source not found", 404);

    const source = await prisma.source.findFirst({
      where: { id: access.source.id, workspaceId: user.workspaceId },
      select: {
        id: true,
        name: true,
        type: true,
        status: true,
        itemsIndexed: true,
        lastSyncedAt: true,
        errorMessage: true,
        createdAt: true,
        config: true,
        scheduleEnabled: true,
        syncIntervalMinutes: true,
        nextSyncAt: true,
      },
    });

    if (!source) {
      return errorResponse("Source not found", 404);
    }

    const [syncRun, job] = await Promise.all([
      prisma.syncRun.findFirst({
        where: { sourceId: source.id, workspaceId: user.workspaceId },
        orderBy: { startedAt: "desc" },
      }),
      // dedupeKey is only set while the job is queued or running.
      prisma.job.findUnique({
        where: { dedupeKey: sourceSyncDedupeKey(source.id) },
        select: { id: true, status: true, runAt: true, attempts: true, maxAttempts: true, lastError: true, workspaceId: true },
      }),
    ]);

    const activeJob = job && job.workspaceId === user.workspaceId
      ? { id: job.id, status: job.status, runAt: job.runAt, attempts: job.attempts, maxAttempts: job.maxAttempts, lastError: job.lastError }
      : null;

    return successResponse({ ...source, config: publicSourceConfig(source.config), syncRun, job: activeJob });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("GET /api/sources/[sourceId]/status error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
