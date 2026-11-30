import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { POST as driveWebhook } from "./drive/route";
import { POST as notionWebhook } from "./notion/route";

const NOTION_SECRET = "secret_notion_verification_token_for_tests";

describeDb("provider webhooks (Postgres)", () => {
  let drive: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let notion: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const channelId = `chan-${randomUUID()}`;
  const channelToken = `tok-${randomUUID()}`;
  const notionWorkspaceId = randomUUID();
  const original = process.env.NOTION_WEBHOOK_VERIFICATION_TOKEN;

  beforeAll(async () => {
    drive = await createWorkspaceFixture("google_drive");
    await prisma.source.update({
      where: { id: drive.source.id },
      data: { syncCursor: { driveChannel: { id: channelId, token: channelToken, resourceId: "res-1" } } },
    });
    notion = await createWorkspaceFixture("notion");
    await prisma.source.update({ where: { id: notion.source.id }, data: { config: { notionWorkspaceId } } });
    process.env.NOTION_WEBHOOK_VERIFICATION_TOKEN = NOTION_SECRET;
  });
  afterEach(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: { in: [drive.workspace.id, notion.workspace.id] } } });
  });
  afterAll(async () => {
    process.env.NOTION_WEBHOOK_VERIFICATION_TOKEN = original;
    await deleteWorkspaceFixture(drive.workspace.id);
    await deleteWorkspaceFixture(notion.workspace.id);
  });

  const driveReq = (headers: Record<string, string>) => new NextRequest("http://test/api/webhooks/drive", { method: "POST", headers });
  const syncJobs = (workspaceId: string) => prisma.job.findMany({ where: { workspaceId, type: "source.sync" } });

  it("Drive: rejects missing headers, unknown channels and wrong tokens without queueing", async () => {
    expect((await driveWebhook(driveReq({}))).status).toBe(400);
    expect((await driveWebhook(driveReq({ "x-goog-channel-id": "nope", "x-goog-channel-token": channelToken, "x-goog-resource-state": "change" }))).status).toBe(401);
    expect((await driveWebhook(driveReq({ "x-goog-channel-id": channelId, "x-goog-channel-token": "wrong", "x-goog-resource-state": "change" }))).status).toBe(401);
    expect(await syncJobs(drive.workspace.id)).toHaveLength(0);
  });

  it("Drive: acknowledges the sync handshake and queues one deduped webhook sync per burst", async () => {
    const headers = { "x-goog-channel-id": channelId, "x-goog-channel-token": channelToken };
    expect((await driveWebhook(driveReq({ ...headers, "x-goog-resource-state": "sync" }))).status).toBe(200);
    expect(await syncJobs(drive.workspace.id)).toHaveLength(0);

    const r1 = await driveWebhook(driveReq({ ...headers, "x-goog-resource-state": "change" }));
    const r2 = await driveWebhook(driveReq({ ...headers, "x-goog-resource-state": "change" }));
    expect(r1.status).toBe(200);
    expect((await r2.json()).data.deduped).toBe(true);
    const jobs = await syncJobs(drive.workspace.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].payload).toMatchObject({ sourceId: drive.source.id, trigger: "webhook" });
    expect(jobs[0].runAt.getTime()).toBeGreaterThan(Date.now()); // debounced
  });

  const notionReq = (body: unknown, signature?: string) => {
    const raw = JSON.stringify(body);
    return {
      raw,
      req: new NextRequest("http://test/api/webhooks/notion", {
        method: "POST",
        body: raw,
        headers: signature === undefined ? {} : { "x-notion-signature": signature },
      }),
    };
  };
  const sign = (raw: string, secret = NOTION_SECRET) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
  const event = { id: "evt-1", type: "page.content_updated", workspace_id: notionWorkspaceId, entity: { id: "page-1", type: "page" } };

  it("Notion: rejects unsigned and wrongly signed events", async () => {
    expect((await notionWebhook(notionReq(event).req)).status).toBe(401);
    expect((await notionWebhook(notionReq(event, "sha256=deadbeef").req)).status).toBe(401);
    const { raw } = notionReq(event);
    expect((await notionWebhook(notionReq(event, sign(raw, "secret_other")).req)).status).toBe(401);
    expect(await syncJobs(notion.workspace.id)).toHaveLength(0);
  });

  it("Notion: a signature over a different body is rejected", async () => {
    const { raw } = notionReq({ ...event, workspace_id: "someone-else" });
    expect((await notionWebhook(notionReq(event, sign(raw)).req)).status).toBe(401);
  });

  it("Notion: queues a webhook sync for sources of that Notion workspace on a valid signature", async () => {
    const { raw } = notionReq(event);
    const res = await notionWebhook(notionReq(event, sign(raw)).req);
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ sources: 1, queued: 1 });
    const jobs = await syncJobs(notion.workspace.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].payload).toMatchObject({ sourceId: notion.source.id, trigger: "webhook", hint: { entity: { id: "page-1" } } });
  });

  it("Notion: answers the one-time verification request without queueing anything", async () => {
    const res = await notionWebhook(notionReq({ verification_token: "secret_abc" }).req);
    expect(res.status).toBe(200);
    expect(await syncJobs(notion.workspace.id)).toHaveLength(0);
  });

  it("Notion: refuses events when no verification token is configured", async () => {
    delete process.env.NOTION_WEBHOOK_VERIFICATION_TOKEN;
    try {
      const { raw } = notionReq(event);
      expect((await notionWebhook(notionReq(event, sign(raw)).req)).status).toBe(503);
    } finally {
      process.env.NOTION_WEBHOOK_VERIFICATION_TOKEN = NOTION_SECRET;
    }
  });
});
