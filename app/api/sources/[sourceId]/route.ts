import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getSourceForUser } from "@/lib/source-access";
import { logAudit } from "@/lib/audit";
import type { Source } from "@prisma/client";
import { stopDriveWatch } from "@/modules/sources/connectors/google-drive";
import { removeCreatedRepoHooks } from "@/modules/sources/connectors/github-webhooks";

export const dynamic = "force-dynamic";

/** Longest the provider clean-up may hold up a disconnect. */
const CLEANUP_TIMEOUT_MS = 8_000;

/**
 * Tell the provider to stop sending us events for this source: stop the Drive push channel, delete
 * the GitHub repository webhooks Corely created. Runs before the delete (it needs the tokens), is
 * best effort and time-boxed: a failure is logged and recorded in the audit row, never blocks.
 */
async function cleanUpProvider(source: Source): Promise<Record<string, unknown> | null> {
  let work: Promise<Record<string, unknown>> | null = null;
  if (source.type === "google_drive") work = stopDriveWatch(source).then((pushChannel) => ({ pushChannel }));
  else if (source.type === "github") work = removeCreatedRepoHooks(source).then((webhooks) => ({ webhooks }));
  if (!work) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Record<string, unknown>>((resolve) => {
    timer = setTimeout(() => resolve({ cleanup: "timed_out" }), CLEANUP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work.catch(() => ({ cleanup: "failed" })), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * DELETE /api/sources/:sourceId — disconnect a source and delete everything indexed from it.
 * Needs sources:write and the source must be the caller's own (or the caller holds sources:manage).
 * First, best effort, stops provider push to us (Drive channel, GitHub webhooks Corely created).
 */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  const { sourceId } = await params;

  try {
    const user = await requirePermission(Permissions.SOURCES_WRITE);

    const access = await getSourceForUser(user, sourceId);
    // A source the caller can neither see nor manage looks missing.
    if (!access || (!access.canRead && !access.canManage)) return errorResponse("Source not found", 404);
    if (!access.canManage) return errorResponse("Only the person who connected this source or a source admin can disconnect it", 403);

    const cleanup = await cleanUpProvider(access.source);
    const incomplete =
      !!cleanup &&
      (cleanup.cleanup !== undefined ||
        cleanup.pushChannel === "failed" ||
        ((cleanup.webhooks as { failed?: number } | undefined)?.failed ?? 0) > 0);
    if (incomplete) {
      console.warn(`[DELETE /api/sources/${sourceId}] Provider clean-up incomplete:`, JSON.stringify(cleanup));
    }

    // Documents, chunks, sync runs and project links cascade with the source row. Memories
    // extracted from its documents would only lose their link (and with it their visibility
    // rule), so they go too.
    await prisma.$transaction([
      prisma.orgMemory.deleteMany({ where: { workspaceId: user.workspaceId, sourceDocument: { sourceId: access.source.id } } }),
      prisma.source.delete({ where: { id: access.source.id } }),
    ]);

    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "source.delete",
      targetType: "source",
      targetId: access.source.id,
      details: JSON.stringify({ name: access.source.name, type: access.source.type, ...(cleanup ?? {}) }),
      request: _request,
    });
    return successResponse({ message: "Source disconnected successfully", sourceId });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error(`[DELETE /api/sources/${sourceId}] Error:`, error);
    return errorResponse("Failed to delete source", 500);
  }
}
