import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getSourceForUser } from "@/lib/source-access";

export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

type RunRow = {
  id: string;
  trigger: string;
  status: string;
  startedAt: Date;
  finishedAt: Date | null;
  itemsSeen: number;
  itemsAdded: number;
  itemsUpdated: number;
  itemsDeleted: number;
  itemsFailed: number;
  error: string | null;
};

const TRIGGER_LABEL: Record<string, string> = {
  manual: "Manual sync",
  schedule: "Scheduled sync",
  webhook: "Sync after a change in the source",
  connect: "First sync",
  upload: "Upload",
  api: "API sync",
};

function describe(run: RunRow): string {
  const label = TRIGGER_LABEL[run.trigger] ?? "Sync";
  if (run.status === "running") return `${label} in progress. ${run.itemsSeen} items checked so far.`;
  if (run.status === "failed") return `${label} failed: ${run.error || "Unknown error"}`;
  const parts = [`${run.itemsAdded} added`, `${run.itemsUpdated} updated`, `${run.itemsDeleted} removed`];
  if (run.itemsFailed > 0) parts.push(`${run.itemsFailed} failed`);
  return `${label} finished. ${run.itemsSeen} items checked: ${parts.join(", ")}.`;
}

/**
 * GET /api/sources/[sourceId]/history?limit=20&cursor=<runId>
 * The source's sync runs (newest first, paginated) and its most recently indexed documents.
 * `history` keeps the shape the sync status dialog reads; `runs` carries the raw run rows.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  try {
    const user = await requirePermission(Permissions.SOURCES_READ);
    const { sourceId } = await params;

    // Sync history and recent document titles need visibility of the source.
    const access = await getSourceForUser(user, sourceId);
    if (!access || !access.canRead) return errorResponse("Source not found", 404);

    const source = await prisma.source.findFirst({
      where: { id: access.source.id, workspaceId: user.workspaceId },
      select: { id: true, name: true, type: true, status: true, itemsIndexed: true, lastSyncedAt: true, nextSyncAt: true, errorMessage: true },
    });
    if (!source) return errorResponse("Source not found", 404);

    const limitParam = Number(req.nextUrl.searchParams.get("limit"));
    const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(Math.floor(limitParam), MAX_LIMIT) : DEFAULT_LIMIT;
    const cursor = req.nextUrl.searchParams.get("cursor");
    if (cursor && !/^[0-9a-f-]{36}$/i.test(cursor)) return errorResponse("Invalid cursor", 400);

    const rows = await prisma.syncRun.findMany({
      where: { sourceId: source.id, workspaceId: user.workspaceId },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true, trigger: true, status: true, startedAt: true, finishedAt: true,
        itemsSeen: true, itemsAdded: true, itemsUpdated: true, itemsDeleted: true, itemsFailed: true, error: true,
      },
    });
    const page = rows.slice(0, limit);
    const nextCursor = rows.length > limit ? page[page.length - 1].id : null;

    const recentDocs = cursor
      ? []
      : await prisma.document.findMany({
          where: { sourceId: source.id, workspaceId: user.workspaceId },
          select: { id: true, title: true, indexedAt: true, indexStatus: true },
          orderBy: { indexedAt: { sort: "desc", nulls: "last" } },
          take: 5,
        });

    return successResponse({
      source: {
        id: source.id,
        name: source.name,
        type: source.type,
        status: source.status,
        itemsIndexed: source.itemsIndexed,
        lastSyncedAt: source.lastSyncedAt?.toISOString() ?? null,
        nextSyncAt: source.nextSyncAt?.toISOString() ?? null,
        errorMessage: source.errorMessage,
      },
      history: page.map(run => ({
        id: run.id,
        type: run.status === "running" ? "sync_running" : run.status === "failed" ? "sync_failed" : "sync_completed",
        status: (run.status === "running" ? "running" : run.status === "failed" ? "error" : "success") as "success" | "error" | "running",
        description: describe(run),
        timestamp: (run.finishedAt ?? run.startedAt).toISOString(),
        itemsIndexed: run.status === "running" ? null : run.itemsAdded + run.itemsUpdated,
      })),
      runs: page.map(run => ({
        ...run,
        startedAt: run.startedAt.toISOString(),
        finishedAt: run.finishedAt?.toISOString() ?? null,
      })),
      nextCursor,
      recentDocuments: recentDocs.map(d => ({
        id: d.id,
        title: d.title,
        indexedAt: d.indexedAt?.toISOString() ?? null,
        indexStatus: d.indexStatus,
      })),
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("GET /api/sources/[sourceId]/history error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
