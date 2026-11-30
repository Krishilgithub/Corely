/**
 * Job and event handlers owned by C7 (memory, insights, digests, project matching, learning loop).
 * Called once from lib/jobs/handlers.ts.
 *
 * Events
 *   source.synced   → memory.process for the documents that changed (chunks of MEMORY_CHUNK), and a
 *                     debounced insights.generate for the workspace
 *   chat.feedback   → recompute feedbackScore of the documents the rated answer cited
 * Jobs
 *   memory.process     match changed documents to projects (incremental), extract memory, then queue
 *                      summaries for the projects whose documents changed
 *   projects.summary   regenerate one project's summary (debounced per project)
 *   insights.generate  content insights for one workspace (debounced per workspace)
 *   memory.nightly     03:20 UTC: feedback decay, insights for every workspace with sources, purge of
 *                      long-expired insights (self-rescheduling, deduped per day)
 *   digest.dispatch    07:40 UTC: queue digest.send for everyone whose digest is due (self-rescheduling)
 *   digest.send        build and send one person's digest for one workspace
 */
import { registerJobHandler } from "../registry";
import { enqueue, PermanentJobError } from "../queue";
import { registerEventHandler } from "@/lib/events";
import { prisma } from "@/lib/db";
import { extractMemoriesForDocuments } from "@/lib/memory/extract";
import { applyMessageFeedback, decayFeedbackScores } from "@/lib/memory/feedback";
import { generateProjectSummary } from "@/lib/memory/project-summary";
import { matchChangedDocuments } from "@/lib/project-matching";
import { generateContentInsights } from "@/lib/insights/generate";
import { dueRecipients, sendDigest } from "@/lib/digest/send";

export const MEMORY_PROCESS_JOB = "memory.process";
export const PROJECT_SUMMARY_JOB = "projects.summary";
export const INSIGHTS_GENERATE_JOB = "insights.generate";
export const MEMORY_NIGHTLY_JOB = "memory.nightly";
export const DIGEST_DISPATCH_JOB = "digest.dispatch";
export const DIGEST_SEND_JOB = "digest.send";

const MEMORY_CHUNK = 10;
const MAX_CHANGED_DOCS = 2000;
const INSIGHTS_DEBOUNCE_MS = 10 * 60_000;
const SUMMARY_DEBOUNCE_MS = 5 * 60_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Next occurrence of hh:mm UTC strictly after `now`. */
export function nextDailyAt(hour: number, minute: number, now = new Date()): Date {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

const dayKey = (job: string, at: Date) => `${job}:${at.toISOString().slice(0, 10)}`;

export async function ensureNightlyScheduled(now = new Date()) {
  const nightly = nextDailyAt(3, 20, now);
  const digest = nextDailyAt(7, 40, now);
  await enqueue(MEMORY_NIGHTLY_JOB, {}, { runAt: nightly, dedupeKey: dayKey(MEMORY_NIGHTLY_JOB, nightly), maxAttempts: 3 });
  await enqueue(DIGEST_DISPATCH_JOB, {}, { runAt: digest, dedupeKey: dayKey(DIGEST_DISPATCH_JOB, digest), maxAttempts: 3 });
}

/** Queue content insights for a workspace, at most one pending run per workspace. */
export function queueInsights(workspaceId: string, delayMs = INSIGHTS_DEBOUNCE_MS) {
  return enqueue(INSIGHTS_GENERATE_JOB, { workspaceId }, {
    workspaceId,
    dedupeKey: `${INSIGHTS_GENERATE_JOB}:${workspaceId}`,
    runAt: new Date(Date.now() + delayMs),
    maxAttempts: 2,
  });
}

export function queueProjectSummary(projectId: string, workspaceId: string, delayMs = SUMMARY_DEBOUNCE_MS) {
  return enqueue(PROJECT_SUMMARY_JOB, { projectId }, {
    workspaceId,
    dedupeKey: `${PROJECT_SUMMARY_JOB}:${projectId}`,
    runAt: new Date(Date.now() + delayMs),
    maxAttempts: 2,
  });
}

/** The source.synced handler: queue memory work for the documents this run changed. */
export async function onSourceSynced(payload: Record<string, unknown>, workspaceId: string): Promise<{ documents: number; jobs: number }> {
  const sourceId = typeof payload.sourceId === "string" ? payload.sourceId : null;
  const startedAt = typeof payload.startedAt === "string" ? new Date(payload.startedAt) : null;
  if (!sourceId || !startedAt || Number.isNaN(startedAt.getTime())) return { documents: 0, jobs: 0 };
  const docs = await prisma.document.findMany({
    where: { workspaceId, sourceId, indexedAt: { gte: startedAt } },
    select: { id: true },
    orderBy: { indexedAt: "asc" },
    take: MAX_CHANGED_DOCS,
  });
  const runId = typeof payload.runId === "string" ? payload.runId : startedAt.toISOString();
  let jobs = 0;
  for (let i = 0; i < docs.length; i += MEMORY_CHUNK) {
    await enqueue(MEMORY_PROCESS_JOB, { workspaceId, documentIds: docs.slice(i, i + MEMORY_CHUNK).map((d) => d.id) }, {
      workspaceId,
      dedupeKey: `${MEMORY_PROCESS_JOB}:${runId}:${i / MEMORY_CHUNK}`,
      maxAttempts: 3,
    });
    jobs++;
  }
  if (docs.length > 0 || Number(payload.deleted ?? 0) > 0) await queueInsights(workspaceId);
  return { documents: docs.length, jobs };
}

export function register(): void {
  registerEventHandler("source.synced", "memory.pipeline", async (payload, meta) => {
    await onSourceSynced(payload, meta.workspaceId);
  });

  registerEventHandler("chat.feedback", "learning.feedback-score", async (payload, meta) => {
    if (typeof payload.messageId !== "string") return;
    await applyMessageFeedback(meta.workspaceId, payload.messageId);
  });

  registerJobHandler<{ workspaceId?: string; documentIds?: unknown }>(MEMORY_PROCESS_JOB, async (payload) => {
    const workspaceId = payload.workspaceId;
    const ids = Array.isArray(payload.documentIds) ? payload.documentIds.filter((x): x is string => typeof x === "string" && UUID_RE.test(x)) : [];
    if (!workspaceId || !UUID_RE.test(workspaceId)) throw new PermanentJobError("memory.process needs a workspaceId");
    if (ids.length === 0) return { skipped: "no documents" };
    const matching = await matchChangedDocuments(workspaceId, ids);
    const extraction = await extractMemoriesForDocuments(workspaceId, ids, { limit: ids.length });
    const projectIds = new Set(matching.affectedProjects);
    if (extraction.created + extraction.updated + extraction.removed > 0) {
      const touched = await prisma.documentProject.findMany({ where: { documentId: { in: ids }, status: "confirmed" }, select: { projectId: true } });
      touched.forEach((t) => projectIds.add(t.projectId));
    }
    for (const projectId of projectIds) await queueProjectSummary(projectId, workspaceId);
    return { matched: matching.matched, ...extraction, remaining: extraction.remaining.length, summaries: projectIds.size };
  });

  registerJobHandler<{ projectId?: string }>(PROJECT_SUMMARY_JOB, async (payload) => {
    if (!payload.projectId || !UUID_RE.test(payload.projectId)) throw new PermanentJobError("projects.summary needs a projectId");
    return generateProjectSummary(payload.projectId);
  });

  registerJobHandler<{ workspaceId?: string }>(INSIGHTS_GENERATE_JOB, async (payload) => {
    if (!payload.workspaceId || !UUID_RE.test(payload.workspaceId)) throw new PermanentJobError("insights.generate needs a workspaceId");
    return generateContentInsights(payload.workspaceId);
  });

  registerJobHandler(MEMORY_NIGHTLY_JOB, async () => {
    try {
      const workspaces = await prisma.workspace.findMany({ where: { sources: { some: {} } }, select: { id: true } });
      let decayed = 0;
      for (const ws of workspaces) {
        decayed += await decayFeedbackScores(ws.id).catch(() => 0);
        await queueInsights(ws.id, 60_000).catch(() => undefined);
      }
      const purged = await prisma.insight.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 60 * 86_400_000) } } });
      return { workspaces: workspaces.length, decayed, purged: purged.count };
    } finally {
      await ensureNightlyScheduled(new Date(Date.now() + 60_000));
    }
  });

  registerJobHandler(DIGEST_DISPATCH_JOB, async () => {
    try {
      const now = new Date();
      const due = await dueRecipients(now);
      for (const r of due) {
        await enqueue(DIGEST_SEND_JOB, r, {
          workspaceId: r.workspaceId,
          dedupeKey: `${DIGEST_SEND_JOB}:${r.userId}:${r.workspaceId}:${now.toISOString().slice(0, 10)}`,
          maxAttempts: 3,
        });
      }
      return { queued: due.length };
    } finally {
      await ensureNightlyScheduled(new Date(Date.now() + 60_000));
    }
  });

  registerJobHandler<{ userId?: string; workspaceId?: string }>(DIGEST_SEND_JOB, async (payload) => {
    if (!payload.userId || !payload.workspaceId) throw new PermanentJobError("digest.send needs userId and workspaceId");
    const outcome = await sendDigest(payload.userId, payload.workspaceId);
    // Retried with backoff by the queue (email provider hiccups).
    if (outcome.status === "failed") throw new Error(`Digest email failed: ${outcome.reason}`);
    return { status: outcome.status, ...(outcome.status === "skipped" ? { reason: outcome.reason } : {}) };
  });

  // Bootstrap the daily jobs on a fresh deployment (not in unit tests, which own their DB rows).
  if (!process.env.VITEST) {
    void ensureNightlyScheduled().catch((err) =>
      console.warn("[memory] could not queue the nightly jobs:", err instanceof Error ? err.message : "error")
    );
  }
}
