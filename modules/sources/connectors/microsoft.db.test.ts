/**
 * Microsoft 365 against Postgres: the JSON lookups the webhook and the Outlook connector rely on
 * (subscription id → source, removed message id → conversation document), and the webhook end to end.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";

process.env.ENCRYPTION_KEY ||= "microsoft-db-test-key";

describeDb("Microsoft 365 (database)", async () => {
  const { prisma } = await import("@/lib/db");
  const { encrypt } = await import("@/lib/crypto");
  const { POST } = await import("@/app/api/webhooks/microsoft/route");
  const { sourceSyncDedupeKey } = await import("@/lib/jobs/source-sync");
  const tag = randomUUID().slice(0, 8);
  let ws = "";
  let sourceId = "";

  beforeAll(async () => {
    ws = (await prisma.workspace.create({ data: { name: `MS ${tag}`, slug: `ms-${tag}` } })).id;
    const user = await prisma.user.create({ data: { workspaceId: ws, email: `ms-${tag}@example.test`, role: "member" } });
    const source = await prisma.source.create({
      data: {
        workspaceId: ws,
        userId: user.id,
        type: "microsoft_outlook",
        name: "Outlook",
        refreshToken: encrypt("rt"),
        config: { notificationSecret: encrypt(`secret-${tag}`) },
        syncCursor: { graphSubscriptionIds: [`sub-a-${tag}`, `sub-b-${tag}`] },
      },
    });
    sourceId = source.id;
    await prisma.document.create({
      data: { workspaceId: ws, sourceId, externalId: "conv:c1", title: "Thread", metadata: { conversation_id: "c1", message_ids: [`m1-${tag}`, `m2-${tag}`] } },
    });
  });

  afterAll(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: ws } }).catch(() => {});
    await prisma.workspace.delete({ where: { id: ws } }).catch(() => {});
  });

  it("finds the source by subscription id and the conversation by message id", async () => {
    const byId = await prisma.source.findFirst({ where: { syncCursor: { path: ["graphSubscriptionIds"], array_contains: [`sub-b-${tag}`] } }, select: { id: true } });
    expect(byId?.id).toBe(sourceId);
    const none = await prisma.source.findFirst({ where: { syncCursor: { path: ["graphSubscriptionIds"], array_contains: [`sub-${tag}`] } }, select: { id: true } });
    expect(none).toBeNull();
    const docs = await prisma.document.findMany({ where: { sourceId, metadata: { path: ["message_ids"], array_contains: [`m2-${tag}`] } }, select: { externalId: true } });
    expect(docs.map(d => d.externalId)).toEqual(["conv:c1"]);
  });

  it("the webhook queues one hinted sync for a verified notification and refuses a forged one", async () => {
    const send = (clientState: string) =>
      POST(
        new NextRequest("https://corely.test/api/webhooks/microsoft", {
          method: "POST",
          body: JSON.stringify({ value: [{ subscriptionId: `sub-a-${tag}`, clientState, changeType: "created", resource: "Users/u/Messages/1" }] }),
        })
      );
    expect((await send("forged")).status).toBe(401);
    expect(await prisma.job.count({ where: { dedupeKey: sourceSyncDedupeKey(sourceId) } })).toBe(0);
    expect((await send(`secret-${tag}`)).status).toBe(202);
    const job = await prisma.job.findUnique({ where: { dedupeKey: sourceSyncDedupeKey(sourceId) } });
    expect(job?.payload).toMatchObject({ sourceId, trigger: "webhook", hint: { provider: "microsoft", resources: ["Users/u/Messages/1"] } });
  });
});
