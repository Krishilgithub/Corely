import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { POST } from "./route";

describeDb("Drive push webhook: channel verification (Postgres)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let other: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const channel = { id: `chan-${randomUUID()}`, token: `tok-${randomUUID()}`, resourceId: "res-a", expiration: Date.now() + 86_400_000 };
  const otherChannel = { id: `chan-${randomUUID()}`, token: `tok-${randomUUID()}`, resourceId: "res-b" };

  beforeAll(async () => {
    fx = await createWorkspaceFixture("google_drive");
    other = await createWorkspaceFixture("google_drive");
    await prisma.source.update({ where: { id: fx.source.id }, data: { syncCursor: { pageToken: "1", driveChannel: channel } } });
    await prisma.source.update({ where: { id: other.source.id }, data: { syncCursor: { driveChannel: otherChannel } } });
  });
  afterEach(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: { in: [fx.workspace.id, other.workspace.id] } } });
  });
  afterAll(async () => {
    await deleteWorkspaceFixture(fx.workspace.id);
    await deleteWorkspaceFixture(other.workspace.id);
  });

  const req = (headers: Record<string, string>) => new NextRequest("http://test/api/webhooks/drive", { method: "POST", headers });
  const jobs = (workspaceId: string) => prisma.job.findMany({ where: { workspaceId, type: "source.sync" } });

  it("rejects a token from another source's channel and a wrong resource id", async () => {
    const crossed = await POST(req({ "x-goog-channel-id": channel.id, "x-goog-channel-token": otherChannel.token, "x-goog-resource-state": "change" }));
    expect(crossed.status).toBe(401);
    const wrongResource = await POST(
      req({ "x-goog-channel-id": channel.id, "x-goog-channel-token": channel.token, "x-goog-resource-id": "res-b", "x-goog-resource-state": "change" })
    );
    expect(wrongResource.status).toBe(401);
    const oversized = await POST(req({ "x-goog-channel-id": "x".repeat(600), "x-goog-channel-token": channel.token }));
    expect(oversized.status).toBe(401);
    expect(await jobs(fx.workspace.id)).toHaveLength(0);
    expect(await jobs(other.workspace.id)).toHaveLength(0);
  });

  it("queues a hinted, debounced webhook sync only for the matching source", async () => {
    const res = await POST(
      req({
        "x-goog-channel-id": channel.id,
        "x-goog-channel-token": channel.token,
        "x-goog-resource-id": "res-a",
        "x-goog-resource-state": "change",
        "x-goog-message-number": "7",
      })
    );
    expect(res.status).toBe(200);
    const queued = await jobs(fx.workspace.id);
    expect(queued).toHaveLength(1);
    expect(queued[0].payload).toMatchObject({
      sourceId: fx.source.id,
      trigger: "webhook",
      hint: { provider: "google_drive", resourceState: "change", messageNumber: "7" },
    });
    expect(await jobs(other.workspace.id)).toHaveLength(0);
  });
});
