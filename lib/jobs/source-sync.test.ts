import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const syncNotion = vi.fn();
const syncSlack = vi.fn();
vi.mock("@/modules/sources/connectors/notion", () => ({ syncNotion: (...a: unknown[]) => syncNotion(...a) }));
vi.mock("@/modules/sources/connectors/slack", () => ({ syncSlack: (...a: unknown[]) => syncSlack(...a) }));

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "./test-fixtures";
import { handleSourceSync, enqueueSourceSync, sourceSyncDedupeKey, INTERRUPTED_RUN_MESSAGE } from "./source-sync";
import { schedulerTick, cleanupJobs } from "./scheduler";
import { PermanentJobError, RescheduleJobError } from "./queue";
import type { Job } from "@prisma/client";

const ctx = (id = "00000000-0000-0000-0000-000000000000") => ({ job: { id } as Job, workerId: "test" });

describeDb("source.sync handler and scheduler (Postgres, connectors mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;

  beforeAll(async () => {
    fx = await createWorkspaceFixture("notion");
  });
  afterAll(async () => {
    await deleteWorkspaceFixture(fx.workspace.id);
  });
  beforeEach(async () => {
    syncNotion.mockReset();
    syncSlack.mockReset();
    await prisma.job.deleteMany({ where: { workspaceId: fx.workspace.id } });
    await prisma.syncRun.deleteMany({ where: { sourceId: fx.source.id } });
    await prisma.source.update({ where: { id: fx.source.id }, data: { status: "idle", errorMessage: null, nextSyncAt: null, scheduleEnabled: true } });
  });

  it("wraps a successful connector run in a SyncRun and leaves project work to the source.synced event", async () => {
    syncNotion.mockImplementation(async (sourceId: string, c: { runId: string }) => {
      expect(sourceId).toBe(fx.source.id);
      expect(c.runId).toMatch(/[0-9a-f-]{36}/);
      // legacy connectors set their own status
      await prisma.source.update({ where: { id: sourceId }, data: { status: "synced" } });
    });
    await handleSourceSync({ sourceId: fx.source.id, trigger: "manual" }, ctx());

    const run = await prisma.syncRun.findFirstOrThrow({ where: { sourceId: fx.source.id } });
    expect(run).toMatchObject({ status: "succeeded", trigger: "manual" });
    const source = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(source.status).toBe("synced");
    expect(source.nextSyncAt).not.toBeNull();
    expect(await prisma.job.count({ where: { workspaceId: fx.workspace.id, type: "projects.refresh" } })).toBe(0);
  });

  it("records failures that happen before the connector's own try (CON-12) and does not retry them", async () => {
    syncNotion.mockRejectedValue(new Error("Source has no access token"));
    await expect(handleSourceSync({ sourceId: fx.source.id, trigger: "schedule" }, ctx())).rejects.toBeInstanceOf(PermanentJobError);

    const run = await prisma.syncRun.findFirstOrThrow({ where: { sourceId: fx.source.id } });
    expect(run.status).toBe("failed");
    expect(run.error).toBe("Source has no access token");
    const source = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(source.status).toBe("error");
    expect(source.errorMessage).toBe("Source has no access token");
  });

  it("rethrows transient errors so the queue retries them, still closing the run", async () => {
    syncNotion.mockRejectedValue(Object.assign(new Error("Notion 503"), { status: 503 }));
    await expect(handleSourceSync({ sourceId: fx.source.id, trigger: "schedule" }, ctx())).rejects.not.toBeInstanceOf(PermanentJobError);
    const run = await prisma.syncRun.findFirstOrThrow({ where: { sourceId: fx.source.id } });
    expect(run.status).toBe("failed");
  });

  it("treats a connector that set status error (without throwing) as a failed run", async () => {
    syncNotion.mockImplementation(async (id: string) => {
      await prisma.source.update({ where: { id }, data: { status: "error", errorMessage: "Notion token revoked" } });
    });
    await handleSourceSync({ sourceId: fx.source.id, trigger: "manual" }, ctx());
    const run = await prisma.syncRun.findFirstOrThrow({ where: { sourceId: fx.source.id } });
    expect(run).toMatchObject({ status: "failed", error: "Notion token revoked" });
  });

  it("closes orphaned running runs before starting, and reschedules if another sync job is live", async () => {
    const orphan = await prisma.syncRun.create({ data: { workspaceId: fx.workspace.id, sourceId: fx.source.id, trigger: "manual" } });
    syncNotion.mockResolvedValue(undefined);
    await handleSourceSync({ sourceId: fx.source.id, trigger: "manual" }, ctx());
    const closed = await prisma.syncRun.findUniqueOrThrow({ where: { id: orphan.id } });
    expect(closed).toMatchObject({ status: "failed", error: INTERRUPTED_RUN_MESSAGE });

    const other = await prisma.job.create({
      data: { type: "source.sync", workspaceId: fx.workspace.id, payload: { sourceId: fx.source.id }, status: "running", lockedAt: new Date(), lockedBy: "other", attempts: 1 },
    });
    await expect(handleSourceSync({ sourceId: fx.source.id, trigger: "manual" }, ctx())).rejects.toBeInstanceOf(RescheduleJobError);
    await prisma.job.delete({ where: { id: other.id } });
  });

  it("does nothing for a deleted source and fails unsupported types permanently", async () => {
    await handleSourceSync({ sourceId: "00000000-0000-0000-0000-00000000dead", trigger: "manual" }, ctx());
    const upload = await prisma.source.create({ data: { workspaceId: fx.workspace.id, userId: fx.user.id, type: "upload", name: "Uploads" } });
    await expect(handleSourceSync({ sourceId: upload.id, trigger: "manual" }, ctx())).rejects.toBeInstanceOf(PermanentJobError);
    expect((await prisma.source.findUniqueOrThrow({ where: { id: upload.id } })).status).toBe("error");
    await prisma.source.delete({ where: { id: upload.id } });
  });

  it("dedupes syncs per source", async () => {
    const a = await enqueueSourceSync(fx.source, "manual");
    const b = await enqueueSourceSync(fx.source, "webhook");
    expect(b.deduped).toBe(true);
    expect(b.id).toBe(a.id);
    expect(a.dedupeKey).toBe(sourceSyncDedupeKey(fx.source.id));
  });

  it("scheduler queues due sources once, skips disabled/not-due ones, and fails stale runs", async () => {
    const slack = await prisma.source.create({
      data: { workspaceId: fx.workspace.id, userId: fx.user.id, type: "slack", name: "Slack", nextSyncAt: new Date(Date.now() + 3600_000) },
    });
    const disabled = await prisma.source.create({
      data: { workspaceId: fx.workspace.id, userId: fx.user.id, type: "linear", name: "Linear", scheduleEnabled: false },
    });
    const stale = await prisma.syncRun.create({
      data: { workspaceId: fx.workspace.id, sourceId: slack.id, trigger: "schedule", startedAt: new Date(Date.now() - 3 * 3600_000) },
    });
    try {
      const first = await schedulerTick(new Date(), { workspaceId: fx.workspace.id });
      expect(first.syncsQueued).toBe(1); // only the notion source (nextSyncAt null)
      expect(first.staleRunsFailed).toBe(1);
      const jobs = await prisma.job.findMany({ where: { workspaceId: fx.workspace.id, type: "source.sync" } });
      expect(jobs.map(j => (j.payload as { sourceId: string }).sourceId)).toEqual([fx.source.id]);
      expect((jobs[0].payload as { trigger: string }).trigger).toBe("schedule");
      expect((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).nextSyncAt!.getTime()).toBeGreaterThan(Date.now());
      expect((await prisma.syncRun.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe("failed");
      expect((await prisma.source.findUniqueOrThrow({ where: { id: slack.id } })).status).toBe("error");

      const second = await schedulerTick(new Date(), { workspaceId: fx.workspace.id });
      expect(second.syncsQueued).toBe(0);
      expect(await prisma.job.count({ where: { workspaceId: fx.workspace.id, type: "source.sync" } })).toBe(1);
    } finally {
      await prisma.source.deleteMany({ where: { id: { in: [slack.id, disabled.id] } } });
    }
  });

  it("scheduler un-sticks sources left 'syncing' with no run and no job", async () => {
    await prisma.source.update({ where: { id: fx.source.id }, data: { scheduleEnabled: false } });
    // Raw SQL: Prisma would bump updated_at.
    await prisma.$executeRaw`UPDATE sources SET status = 'syncing', updated_at = now() - interval '2 hours' WHERE id = ${fx.source.id}::uuid`;
    const result = await schedulerTick(new Date(), { workspaceId: fx.workspace.id });
    expect(result.stuckSourcesReset).toBe(1);
    const source = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(source.status).toBe("error");
    expect(source.errorMessage).toMatch(/stopped without finishing/);
  });

  it("cleanup prunes old finished jobs but keeps recent and active ones", async () => {
    const old = new Date(Date.now() - 40 * 86_400_000);
    const oldDone = await prisma.job.create({ data: { type: "test.a3.cleanup", workspaceId: fx.workspace.id, status: "succeeded", finishedAt: old } });
    const oldDead = await prisma.job.create({ data: { type: "test.a3.cleanup", workspaceId: fx.workspace.id, status: "dead", finishedAt: old } });
    const recent = await prisma.job.create({ data: { type: "test.a3.cleanup", workspaceId: fx.workspace.id, status: "succeeded", finishedAt: new Date() } });
    const queued = await prisma.job.create({ data: { type: "test.a3.cleanup", workspaceId: fx.workspace.id } });
    await cleanupJobs();
    const left = await prisma.job.findMany({ where: { id: { in: [oldDone.id, oldDead.id, recent.id, queued.id] } }, select: { id: true } });
    expect(left.map(j => j.id).sort()).toEqual([recent.id, queued.id].sort());
  });
});
