import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";

// Acting user (shape of requirePermission's result) or an error message it throws.
type Actor = { id: string; workspaceId: string; roleId: string | null; workspaceRole: { permissions: string[] } };
let actor: Actor | string = "Unauthorized";
const writer = (id: string, workspaceId: string, permissions = ["sources:read", "sources:write"]): Actor => ({
  id, workspaceId, roleId: null, workspaceRole: { permissions },
});
vi.mock("@/lib/auth-server", () => ({
  requirePermission: vi.fn(async () => {
    if (typeof actor === "string") throw new Error(actor);
    return actor;
  }),
}));

const { POST: sync } = await import("./route");
const { GET: status } = await import("../status/route");
const { GET: history } = await import("../history/route");

const params = (sourceId: string) => ({ params: Promise.resolve({ sourceId }) });
const req = (url: string, method = "GET") => new NextRequest(`http://test${url}`, { method });

describeDb("sync, status and history routes (Postgres)", () => {
  let mine: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let theirs: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const inline = process.env.JOBS_RUN_INLINE;

  beforeAll(async () => {
    process.env.JOBS_RUN_INLINE = "false"; // no `after()` outside a request
    mine = await createWorkspaceFixture("notion");
    theirs = await createWorkspaceFixture("notion");
  });
  afterAll(async () => {
    process.env.JOBS_RUN_INLINE = inline;
    await deleteWorkspaceFixture(mine.workspace.id);
    await deleteWorkspaceFixture(theirs.workspace.id);
  });
  beforeEach(() => {
    actor = writer(mine.user.id, mine.workspace.id);
  });

  it("requires sign-in and sources:write", async () => {
    actor = "Unauthorized";
    expect((await sync(req(`/api/sources/${mine.source.id}/sync`, "POST"), params(mine.source.id))).status).toBe(401);
    actor = "Forbidden: Insufficient permissions";
    expect((await sync(req(`/api/sources/${mine.source.id}/sync`, "POST"), params(mine.source.id))).status).toBe(403);
  });

  it("cannot sync, read status or read history of another workspace's source", async () => {
    const id = theirs.source.id;
    expect((await sync(req(`/api/sources/${id}/sync`, "POST"), params(id))).status).toBe(404);
    expect((await status(req(`/api/sources/${id}/status`), params(id))).status).toBe(404);
    expect((await history(req(`/api/sources/${id}/history`), params(id))).status).toBe(404);
    expect(await prisma.job.count({ where: { workspaceId: theirs.workspace.id } })).toBe(0);
  });

  it("needs manage rights to sync, and visibility to read status/history", async () => {
    const colleague = await prisma.user.create({ data: { workspaceId: mine.workspace.id, email: `a3-colleague-${mine.tag}@jobs.test` } });
    const mailbox = await prisma.source.create({ data: { workspaceId: mine.workspace.id, userId: mine.user.id, type: "gmail", name: "Owner mailbox" } });
    try {
      actor = writer(colleague.id, mine.workspace.id);
      // Workspace tool (visible to everyone) owned by someone else: readable, not syncable.
      expect((await status(req(`/api/sources/${mine.source.id}/status`), params(mine.source.id))).status).toBe(200);
      expect((await history(req(`/api/sources/${mine.source.id}/history`), params(mine.source.id))).status).toBe(200);
      expect((await sync(req(`/api/sources/${mine.source.id}/sync`, "POST"), params(mine.source.id))).status).toBe(403);
      // Someone else's private mailbox: invisible.
      expect((await status(req(`/api/sources/${mailbox.id}/status`), params(mailbox.id))).status).toBe(404);
      expect((await history(req(`/api/sources/${mailbox.id}/history`), params(mailbox.id))).status).toBe(404);
      expect((await sync(req(`/api/sources/${mailbox.id}/sync`, "POST"), params(mailbox.id))).status).toBe(404);
      // sources:manage may sync any source it can see.
      actor = writer(colleague.id, mine.workspace.id, ["sources:read", "sources:write", "sources:manage"]);
      expect((await sync(req(`/api/sources/${mine.source.id}/sync`, "POST"), params(mine.source.id))).status).toBe(202);
      expect(await prisma.job.count({ where: { workspaceId: mine.workspace.id } })).toBe(1);
    } finally {
      await prisma.job.deleteMany({ where: { workspaceId: mine.workspace.id } });
      await prisma.source.delete({ where: { id: mailbox.id } });
      await prisma.user.delete({ where: { id: colleague.id } });
    }
  });

  it("queues one sync job per source and reports it in status", async () => {
    const first = await sync(req(`/api/sources/${mine.source.id}/sync`, "POST"), params(mine.source.id));
    expect(first.status).toBe(202);
    const a = (await first.json()).data;
    expect(a.job).toMatchObject({ status: "queued", deduped: false });

    const second = await sync(req(`/api/sources/${mine.source.id}/sync`, "POST"), params(mine.source.id));
    expect(second.status).toBe(200);
    const b = (await second.json()).data;
    expect(b.job).toMatchObject({ id: a.job.id, deduped: true });

    const s = (await (await status(req(`/api/sources/${mine.source.id}/status`), params(mine.source.id))).json()).data;
    expect(s.job).toMatchObject({ id: a.job.id, status: "queued" });
    expect(s.scheduleEnabled).toBe(true);
  });

  it("refuses source types with nothing to sync", async () => {
    const upload = await prisma.source.create({ data: { workspaceId: mine.workspace.id, userId: mine.user.id, type: "upload", name: "Uploads" } });
    expect((await sync(req(`/api/sources/${upload.id}/sync`, "POST"), params(upload.id))).status).toBe(400);
  });

  it("lists real sync runs newest first with cursor pagination", async () => {
    const base = Date.now() - 10 * 3600_000;
    for (let i = 0; i < 5; i++) {
      await prisma.syncRun.create({
        data: {
          workspaceId: mine.workspace.id, sourceId: mine.source.id, trigger: i % 2 ? "schedule" : "manual",
          status: i === 4 ? "failed" : "succeeded", error: i === 4 ? "Token revoked" : null,
          startedAt: new Date(base + i * 60_000), finishedAt: new Date(base + i * 60_000 + 1000), itemsSeen: i, itemsAdded: i,
        },
      });
    }
    const page1 = (await (await history(req(`/api/sources/${mine.source.id}/history?limit=3`), params(mine.source.id))).json()).data;
    expect(page1.history).toHaveLength(3);
    expect(page1.history[0]).toMatchObject({ status: "error", description: expect.stringContaining("Token revoked") });
    expect(page1.runs[0].startedAt > page1.runs[1].startedAt).toBe(true);
    expect(page1.nextCursor).toBe(page1.runs[2].id);

    const page2 = (await (await history(req(`/api/sources/${mine.source.id}/history?limit=3&cursor=${page1.nextCursor}`), params(mine.source.id))).json()).data;
    expect(page2.history).toHaveLength(2);
    expect(page2.nextCursor).toBeNull();
    const ids = [...page1.runs, ...page2.runs].map((r: { id: string }) => r.id);
    expect(new Set(ids).size).toBe(5);

    expect((await history(req(`/api/sources/${mine.source.id}/history?cursor=bad`), params(mine.source.id))).status).toBe(400);
  });
});
