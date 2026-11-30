/**
 * POST /api/sources/[sourceId]/sync — queue a sync of one source (CON-04).
 *
 * The sync runs as a `source.sync` job: durable, retried with backoff, recorded as a SyncRun. At most
 * one sync per source is queued or running; asking again returns that job. Right after responding,
 * this route starts the job in the background (Next `after`), so a manual sync begins at once instead
 * of waiting for the next cron/worker pass. Set JOBS_RUN_INLINE=false to leave it to the worker.
 */
import { NextRequest, after } from "next/server";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getSourceForUser } from "@/lib/source-access";
import { enqueueSourceSync, isSyncableSourceType, registerBuiltInJobHandlers, runJobById, defaultWorkerId } from "@/lib/jobs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// The inline run keeps the function alive after the response.
export const maxDuration = 300;

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  try {
    // Starting a sync changes the source, so it needs write access.
    const user = await requirePermission(Permissions.SOURCES_WRITE);
    const { sourceId } = await params;

    // sources:write plus manage rights on this source (its owner or a source admin).
    const access = await getSourceForUser(user, sourceId);
    if (!access || (!access.canRead && !access.canManage)) return errorResponse("Source not found", 404);
    if (!access.canManage) return errorResponse("Only the person who connected this source or a source admin can sync it", 403);
    const source = access.source;
    if (!isSyncableSourceType(source.type)) {
      return errorResponse(`Sources of type "${source.type}" have nothing to sync.`, 400);
    }

    const job = await enqueueSourceSync(source, "manual");

    if (job.status === "queued" && process.env.JOBS_RUN_INLINE !== "false") {
      after(async () => {
        try {
          registerBuiltInJobHandlers();
          await runJobById(job.id, defaultWorkerId("inline"));
        } catch (err) {
          // The job stays queued (or its lock expires) and the cron/worker picks it up.
          console.error("[Sync] Inline run failed:", err instanceof Error ? err.message : err);
        }
      });
    }

    const syncRun = await prisma.syncRun.findFirst({
      where: { sourceId: source.id, workspaceId: user.workspaceId },
      orderBy: { startedAt: "desc" },
    });

    return successResponse(
      {
        message: job.deduped ? "A sync of this source is already queued or running" : "Sync queued",
        sourceId: source.id,
        job: { id: job.id, status: job.status, runAt: job.runAt, attempts: job.attempts, deduped: job.deduped },
        // The latest run: the one in progress when a sync was already running, otherwise the previous one.
        syncRun,
      },
      job.deduped ? 200 : 202
    );
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("POST /api/sources/[sourceId]/sync error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
