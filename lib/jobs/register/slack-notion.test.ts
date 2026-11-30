import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { RescheduleJobError } from "../queue";
import { enqueueSourceSync } from "../source-sync";
import { FOLLOWUP_SYNC_JOB, handleFollowupSync, queueHintedSync } from "./slack-notion";
import { appendPending, drainPending, MAX_PENDING_ITEMS } from "@/modules/sources/connectors/slack-notion-state";

describeDb("Slack/Notion hinted syncs and follow-ups (Postgres)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;

  beforeAll(async () => {
    fx = await createWorkspaceFixture("slack");
  });
  afterEach(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: fx.workspace.id } });
    await prisma.source.update({ where: { id: fx.source.id }, data: { syncCursor: {} } });
  });
  afterAll(async () => {
    await deleteWorkspaceFixture(fx.workspace.id);
  });

  it("pending inbox: append dedupes, drain empties, overflow collapses", async () => {
    await prisma.source.update({ where: { id: fx.source.id }, data: { syncCursor: { channels: { C1: { latestTs: "1.0" } } } } });
    await appendPending([fx.source.id], [{ k: "day", c: "C1", v: "2026-11-29" }]);
    await appendPending([fx.source.id], [{ k: "day", c: "C1", v: "2026-11-29" }]);
    await appendPending([fx.source.id], [{ k: "thread", c: "C1", ts: "2.0" }]);
    expect(await drainPending(fx.source.id)).toEqual([
      { k: "day", c: "C1", v: "2026-11-29" },
      { k: "thread", c: "C1", ts: "2.0" },
    ]);
    expect(await drainPending(fx.source.id)).toEqual([]);
    // Other cursor keys are untouched.
    expect((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor).toEqual({ channels: { C1: { latestTs: "1.0" } } });

    const many = Array.from({ length: MAX_PENDING_ITEMS }, (_, i) => ({ k: "day", c: "C1", v: `d${i}` }));
    await appendPending([fx.source.id], many);
    await appendPending([fx.source.id], [{ k: "day", c: "C2", v: "x" }]);
    expect(await drainPending(fx.source.id)).toEqual([{ k: "overflow" }]);
  });

  it("a webhook while a sync runs queues a follow-up that waits for it", async () => {
    const running = await enqueueSourceSync(fx.source, "schedule");
    await prisma.job.update({ where: { id: running.id }, data: { status: "running", lockedAt: new Date(), lockedBy: "test" } });

    const { followup } = await queueHintedSync(fx.source, [{ k: "day", c: "C1", v: "2026-11-29" }], { debounceMs: 0 });
    expect(followup).toBe(true);
    const follow = await prisma.job.findFirstOrThrow({ where: { workspaceId: fx.workspace.id, type: FOLLOWUP_SYNC_JOB } });
    expect(follow.payload).toMatchObject({ sourceId: fx.source.id, trigger: "webhook" });

    // While the sync runs, the follow-up asks to be rescheduled.
    await expect(handleFollowupSync({ sourceId: fx.source.id, trigger: "webhook" })).rejects.toBeInstanceOf(RescheduleJobError);

    // Once it finished, the follow-up queues the next sync.
    await prisma.job.update({ where: { id: running.id }, data: { status: "succeeded", dedupeKey: null, finishedAt: new Date() } });
    await handleFollowupSync({ sourceId: fx.source.id, trigger: "webhook" });
    const queued = await prisma.job.findMany({ where: { workspaceId: fx.workspace.id, type: "source.sync", status: "queued" } });
    expect(queued).toHaveLength(1);
  });
});
