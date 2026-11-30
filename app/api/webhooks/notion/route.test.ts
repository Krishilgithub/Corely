import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { POST } from "./route";

const SECRET = "secret_notion_b2_tests";

describeDb("POST /api/webhooks/notion → pending work (Postgres)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const notionWorkspaceId = randomUUID();
  const pageId = randomUUID();
  const original = process.env.NOTION_WEBHOOK_VERIFICATION_TOKEN;

  beforeAll(async () => {
    process.env.NOTION_WEBHOOK_VERIFICATION_TOKEN = SECRET;
    fx = await createWorkspaceFixture("notion");
    await prisma.source.update({ where: { id: fx.source.id }, data: { config: { notionWorkspaceId } } });
  });
  afterEach(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: fx.workspace.id } });
    await prisma.source.update({ where: { id: fx.source.id }, data: { syncCursor: {} } });
  });
  afterAll(async () => {
    process.env.NOTION_WEBHOOK_VERIFICATION_TOKEN = original;
    await deleteWorkspaceFixture(fx.workspace.id);
  });

  const post = (event: Record<string, unknown>) => {
    const raw = JSON.stringify({ id: randomUUID(), workspace_id: notionWorkspaceId, timestamp: "2026-11-29T10:00:00.000Z", ...event });
    const signature = `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`;
    return POST(new NextRequest("http://test/api/webhooks/notion", { method: "POST", body: raw, headers: { "x-notion-signature": signature } }));
  };
  const pending = async () => ((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor as { pending?: unknown[] }).pending;

  it("page edits become pending page work behind one deduped sync", async () => {
    await post({ type: "page.content_updated", entity: { id: pageId, type: "page" } });
    await post({ type: "page.properties_updated", entity: { id: pageId, type: "page" } });
    expect(await pending()).toEqual([{ k: "page", id: pageId }]);
    expect(await prisma.job.count({ where: { workspaceId: fx.workspace.id, type: "source.sync" } })).toBe(1);
  });

  it("a deleted page's document is removed immediately and the subtree is queued", async () => {
    await prisma.document.create({ data: { workspaceId: fx.workspace.id, sourceId: fx.source.id, externalId: pageId, title: "Old page" } });
    const res = await post({ type: "page.deleted", entity: { id: pageId, type: "page" } });
    expect(res.status).toBe(200);
    expect(await prisma.document.count({ where: { sourceId: fx.source.id } })).toBe(0);
    expect(await pending()).toEqual([{ k: "page_deleted", id: pageId }]);
  });

  it("database changes queue row work with the event time; comments are ignored", async () => {
    const dbId = randomUUID();
    await post({ type: "data_source.content_updated", entity: { id: dbId, type: "data_source" } });
    expect(await pending()).toEqual([{ k: "data_source", id: dbId, t: "2026-11-29T10:00:00.000Z" }]);
    const res = await post({ type: "comment.created", entity: { id: randomUUID(), type: "comment" } });
    expect((await res.json()).data).toMatchObject({ status: "ignored" });
  });
});
