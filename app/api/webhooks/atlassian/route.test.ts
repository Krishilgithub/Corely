import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { SignJWT } from "jose";

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { signAtlassianPayload } from "@/modules/sources/connectors/atlassian-webhooks";
import { POST } from "./route";

const CLIENT_SECRET = "atlassian-client-secret";
const HOOK_SECRET = "atlassian-manual-secret";
const OWN_SECRET = "per-source-secret";

describeDb("POST /api/webhooks/atlassian (Postgres)", () => {
  let jira: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let otherSite: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let conf: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const cloudA = randomUUID();
  const cloudB = randomUUID();
  const env = { client: process.env.ATLASSIAN_CLIENT_SECRET, hook: process.env.ATLASSIAN_WEBHOOK_SECRET };

  beforeAll(async () => {
    jira = await createWorkspaceFixture("jira");
    await prisma.source.update({ where: { id: jira.source.id }, data: { config: { cloudId: cloudA, siteUrl: "https://acme.atlassian.net", jiraWebhookIds: [7] } } });
    // Another site that happens to have the same webhook id.
    otherSite = await createWorkspaceFixture("jira");
    await prisma.source.update({ where: { id: otherSite.source.id }, data: { config: { cloudId: cloudB, siteUrl: "https://beta.atlassian.net", jiraWebhookIds: [7] } } });
    conf = await createWorkspaceFixture("confluence");
    await prisma.source.update({ where: { id: conf.source.id }, data: { config: { cloudId: cloudA, webhookSecret: encrypt(OWN_SECRET) } } });
    for (const [s, ext] of [
      [jira.source, "jira-issue-10001"],
      [otherSite.source, "jira-issue-10001"],
    ] as const) {
      await prisma.document.create({ data: { workspaceId: s.workspaceId, sourceId: s.id, externalId: ext, title: "Doc" } });
    }
    process.env.ATLASSIAN_CLIENT_SECRET = CLIENT_SECRET;
    process.env.ATLASSIAN_WEBHOOK_SECRET = HOOK_SECRET;
  });
  afterEach(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: { in: [jira.workspace.id, otherSite.workspace.id, conf.workspace.id] } } });
  });
  afterAll(async () => {
    process.env.ATLASSIAN_CLIENT_SECRET = env.client;
    process.env.ATLASSIAN_WEBHOOK_SECRET = env.hook;
    for (const fx of [jira, otherSite, conf]) await deleteWorkspaceFixture(fx.workspace.id);
  });

  const token = (secret = CLIENT_SECRET) => new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("2m").sign(new TextEncoder().encode(secret));
  const jwtReq = async (body: Record<string, unknown>, secret = CLIENT_SECRET) =>
    new NextRequest("http://test/api/webhooks/atlassian", { method: "POST", body: JSON.stringify(body), headers: { authorization: `JWT ${await token(secret)}` } });
  const hubReq = (sourceId: string, body: Record<string, unknown>, secret = HOOK_SECRET) => {
    const raw = JSON.stringify(body);
    return new NextRequest(`http://test/api/webhooks/atlassian?source=${sourceId}`, { method: "POST", body: raw, headers: { "x-hub-signature": signAtlassianPayload(raw, secret) } });
  };
  const jobs = (workspaceId: string) => prisma.job.findMany({ where: { workspaceId, type: "source.sync" } });
  const issueSelf = (cloud: string) => `https://api.atlassian.com/ex/jira/${cloud}/rest/api/2/issue/10001`;

  it("refuses unsigned, wrongly signed and unconfigured deliveries", async () => {
    const event = { webhookEvent: "jira:issue_updated", matchedWebhookIds: [7], issue: { id: "10001", self: issueSelf(cloudA) } };
    const unsigned = new NextRequest("http://test/api/webhooks/atlassian", { method: "POST", body: JSON.stringify(event) });
    expect((await POST(unsigned)).status).toBe(401);
    expect((await POST(await jwtReq(event, "wrong-secret"))).status).toBe(401);
    expect((await POST(hubReq(jira.source.id, event, "wrong"))).status).toBe(401);
    // A per-source secret only unlocks its own source.
    expect((await POST(hubReq(jira.source.id, event, OWN_SECRET))).status).toBe(401);
    expect((await POST(hubReq("not-a-uuid", event))).status).toBe(401);
    expect(await jobs(jira.workspace.id)).toHaveLength(0);

    process.env.ATLASSIAN_CLIENT_SECRET = "";
    expect((await POST(await jwtReq(event))).status).toBe(503);
    process.env.ATLASSIAN_CLIENT_SECRET = CLIENT_SECRET;
  });

  it("routes Jira dynamic webhooks by webhook id AND site, deleting and hinting", async () => {
    const updated = await POST(await jwtReq({ webhookEvent: "jira:issue_updated", matchedWebhookIds: [7], issue: { id: "10002", self: issueSelf(cloudA) } }));
    expect(updated.status).toBe(200);
    const [job] = await jobs(jira.workspace.id);
    expect(job.payload).toMatchObject({ sourceId: jira.source.id, trigger: "webhook", hint: { provider: "jira", issueIds: ["10002"] } });
    expect(await jobs(otherSite.workspace.id)).toHaveLength(0);

    const deleted = await POST(await jwtReq({ webhookEvent: "jira:issue_deleted", matchedWebhookIds: [7], issue: { id: "10001", self: issueSelf(cloudA) } }));
    expect((await deleted.json()).data).toMatchObject({ deleted: 1, sources: 1 });
    expect(await prisma.document.count({ where: { sourceId: jira.source.id, externalId: "jira-issue-10001" } })).toBe(0);
    expect(await prisma.document.count({ where: { sourceId: otherSite.source.id, externalId: "jira-issue-10001" } })).toBe(1);

    // No site in the payload and two candidates: nothing is touched.
    const ambiguous = await POST(await jwtReq({ webhookEvent: "jira:issue_deleted", matchedWebhookIds: [7], issue: { id: "10001" } }));
    expect((await ambiguous.json()).data).toMatchObject({ sources: 0 });
    expect(await prisma.document.count({ where: { sourceId: otherSite.source.id } })).toBe(1);
  });

  it("accepts manually configured webhooks with the shared or per-source secret", async () => {
    const res = await POST(hubReq(conf.source.id, { page: { id: 123, title: "x" }, userAccountId: "u" }));
    expect(res.status).toBe(200);
    const res2 = await POST(hubReq(conf.source.id, { comment: { id: 5, parent: { id: 456 } } }, OWN_SECRET));
    expect(res2.status).toBe(200);
    const [job] = await jobs(conf.workspace.id);
    expect(job.payload).toMatchObject({ sourceId: conf.source.id, hint: { provider: "confluence", contentIds: ["123", "456"] } });
  });
});
