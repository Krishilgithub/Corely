/**
 * GET /api/pipeline — how knowledge moves through this workspace, stage by stage, for the Pipeline
 * page: Connect (sources) → Sync (runs) → Index (documents, chunks) → Ask (answers) → Remember &
 * notice (memory, insights) → Act (automations, approvals). Also the job queue's health and a short
 * feed of recent events. Counts are workspace-wide; the feed only names documents and sources the
 * caller can read. In a demo workspace it also returns the sample questions to try.
 */
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse } from "@/lib/api-response";
import { getVisibleSourceIds } from "@/lib/source-access";
import { getAction } from "@/lib/actions/registry";
import { DEMO_QUESTIONS, isDemoSettings } from "@/lib/demo";
import { demoRouteError } from "@/lib/demo/start";

export const dynamic = "force-dynamic";

type FeedEvent = { id: string; at: string; stage: "sync" | "index" | "act" | "approve"; text: string; status: string };

const DAY_MS = 86_400_000;

export async function GET() {
  try {
    const user = await requirePermission(Permissions.SOURCES_READ);
    const workspaceId = user.workspaceId;
    const since = new Date(Date.now() - 30 * DAY_MS);
    const visible = await getVisibleSourceIds(user);

    const [
      workspace,
      sources,
      syncRuns,
      docsByStatus,
      chunkRows,
      answers,
      memoriesByStatus,
      openInsights,
      workflows,
      runsByStatus,
      approvalsByStatus,
      queued,
      oldestQueued,
      lastFinished,
      recentRuns,
      recentDocs,
      recentWorkflowRuns,
      recentApprovals,
    ] = await Promise.all([
      prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true, settings: true } }),
      prisma.source.findMany({ where: { workspaceId }, select: { id: true, type: true, name: true, status: true, lastSyncedAt: true } }),
      prisma.syncRun.count({ where: { workspaceId, startedAt: { gte: since } } }),
      prisma.document.groupBy({ by: ["indexStatus"], where: { workspaceId }, _count: { _all: true } }),
      prisma.$queryRaw<Array<{ total: bigint; vectors: bigint }>>`
        SELECT count(*) AS total, count(*) FILTER (WHERE embedding IS NOT NULL) AS vectors
        FROM document_chunks WHERE workspace_id = ${workspaceId}::uuid`,
      prisma.answerMetric.groupBy({ by: ["outcome"], where: { workspaceId, createdAt: { gte: since } }, _count: { _all: true } }),
      prisma.orgMemory.groupBy({ by: ["status"], where: { workspaceId }, _count: { _all: true } }),
      prisma.insight.count({ where: { workspaceId, status: "open" } }),
      prisma.workflow.findMany({ where: { workspaceId }, select: { id: true, enabled: true } }),
      prisma.workflowRun.groupBy({ by: ["status"], where: { workspaceId, createdAt: { gte: since } }, _count: { _all: true } }),
      prisma.approval.groupBy({ by: ["status"], where: { workspaceId }, _count: { _all: true } }),
      prisma.job.count({ where: { workspaceId, status: "queued", runAt: { lte: new Date() } } }),
      prisma.job.findFirst({ where: { workspaceId, status: "queued", runAt: { lte: new Date() } }, orderBy: { runAt: "asc" }, select: { runAt: true } }),
      prisma.job.findFirst({ where: { workspaceId, finishedAt: { not: null } }, orderBy: { finishedAt: "desc" }, select: { finishedAt: true, type: true, status: true } }),
      prisma.syncRun.findMany({
        where: { workspaceId, sourceId: { in: visible } },
        orderBy: { startedAt: "desc" },
        take: 12,
        select: { id: true, status: true, startedAt: true, finishedAt: true, itemsAdded: true, itemsUpdated: true, itemsFailed: true, source: { select: { name: true } } },
      }),
      prisma.document.findMany({
        where: { workspaceId, sourceId: { in: visible }, aclMode: { not: "restricted" }, indexedAt: { not: null } },
        orderBy: { indexedAt: "desc" },
        take: 12,
        select: { id: true, title: true, indexedAt: true, indexStatus: true, source: { select: { name: true } } },
      }),
      prisma.workflowRun.findMany({
        where: { workspaceId },
        orderBy: { createdAt: "desc" },
        take: 8,
        select: { id: true, status: true, createdAt: true, workflow: { select: { title: true } } },
      }),
      prisma.approval.findMany({
        where: { workspaceId },
        orderBy: { createdAt: "desc" },
        take: 8,
        select: { id: true, status: true, createdAt: true, decidedAt: true, actionType: true },
      }),
    ]);

    const count = <T extends { _count: { _all: number } }>(rows: T[], pick: (row: T) => string, ...keys: string[]) =>
      rows.filter((r) => keys.includes(pick(r))).reduce((sum, r) => sum + r._count._all, 0);
    const total = <T extends { _count: { _all: number } }>(rows: T[]) => rows.reduce((sum, r) => sum + r._count._all, 0);

    const demo = isDemoSettings(workspace?.settings);
    const feed: FeedEvent[] = [
      ...recentRuns.map((r) => ({
        id: `sync:${r.id}`,
        at: (r.finishedAt ?? r.startedAt).toISOString(),
        stage: "sync" as const,
        status: r.status,
        text:
          r.status === "running"
            ? `Syncing ${r.source.name}`
            : `Synced ${r.source.name}: ${r.itemsAdded} new, ${r.itemsUpdated} updated${r.itemsFailed ? `, ${r.itemsFailed} failed` : ""}`,
      })),
      ...recentDocs.map((d) => ({
        id: `doc:${d.id}`,
        at: d.indexedAt!.toISOString(),
        stage: "index" as const,
        status: d.indexStatus,
        text: `Indexed "${d.title}" from ${d.source.name}`,
      })),
      ...recentWorkflowRuns.map((r) => ({
        id: `run:${r.id}`,
        at: r.createdAt.toISOString(),
        stage: "act" as const,
        status: r.status,
        text: `Automation "${r.workflow.title}" ${r.status === "waiting_approval" ? "is waiting for approval" : r.status.replace("_", " ")}`,
      })),
      ...recentApprovals.map((a) => ({
        id: `approval:${a.id}`,
        at: (a.decidedAt ?? a.createdAt).toISOString(),
        stage: "approve" as const,
        status: a.status,
        text: `${getAction(a.actionType)?.label ?? a.actionType}${demo && a.status === "executed" ? " (simulated, nothing sent)" : ""}`,
      })),
    ]
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 20);

    const chunks = chunkRows[0] ?? { total: BigInt(0), vectors: BigInt(0) };

    return successResponse({
      workspace: { name: workspace?.name ?? "", demo },
      stages: {
        connect: {
          sources: sources.length,
          syncing: sources.filter((s) => s.status === "syncing").length,
          errors: sources.filter((s) => s.status === "error").length,
          types: [...new Set(sources.map((s) => s.type))],
        },
        sync: { runs30d: syncRuns, lastSyncedAt: sources.map((s) => s.lastSyncedAt).filter(Boolean).sort().at(-1) ?? null },
        index: {
          documents: total(docsByStatus),
          indexed: count(docsByStatus, (r) => r.indexStatus, "indexed"),
          pending: count(docsByStatus, (r) => r.indexStatus, "pending"),
          failed: count(docsByStatus, (r) => r.indexStatus, "failed"),
          chunks: Number(chunks.total),
          withVectors: Number(chunks.vectors),
        },
        ask: { answers30d: total(answers), answered: count(answers, (r) => r.outcome, "answered") },
        remember: {
          memories: count(memoriesByStatus, (r) => r.status, "active"),
          superseded: count(memoriesByStatus, (r) => r.status, "superseded"),
          openInsights,
        },
        act: {
          automations: workflows.length,
          enabled: workflows.filter((w) => w.enabled).length,
          runs30d: total(runsByStatus),
          succeeded: count(runsByStatus, (r) => r.status, "succeeded"),
          waiting: count(runsByStatus, (r) => r.status, "waiting_approval"),
          pendingApprovals: count(approvalsByStatus, (r) => r.status, "pending"),
          executed: count(approvalsByStatus, (r) => r.status, "executed"),
        },
      },
      queue: {
        queued,
        oldestQueuedAt: oldestQueued?.runAt.toISOString() ?? null,
        lastFinishedAt: lastFinished?.finishedAt?.toISOString() ?? null,
      },
      feed,
      questions: demo ? DEMO_QUESTIONS : [],
    });
  } catch (error) {
    return demoRouteError(error, "GET /api/pipeline");
  }
}
