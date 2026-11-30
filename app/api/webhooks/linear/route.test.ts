import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { signLinearPayload } from "@/modules/sources/connectors/linear-webhooks";
import { POST } from "./route";

const APP_SECRET = "linear-app-webhook-secret";
const SOURCE_SECRET = "linear-per-source-secret";

describeDb("POST /api/webhooks/linear (Postgres)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let other: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const orgId = `org-${randomUUID()}`;
  const otherOrg = `org-${randomUUID()}`;
  const original = process.env.LINEAR_WEBHOOK_SECRET;

  beforeAll(async () => {
    fx = await createWorkspaceFixture("linear");
    await prisma.source.update({ where: { id: fx.source.id }, data: { config: { linearOrgId: orgId } } });
    other = await createWorkspaceFixture("linear");
    await prisma.source.update({ where: { id: other.source.id }, data: { config: { linearOrgId: otherOrg, webhookSecret: encrypt(SOURCE_SECRET) } } });
    process.env.LINEAR_WEBHOOK_SECRET = APP_SECRET;
  });
  afterEach(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: { in: [fx.workspace.id, other.workspace.id] } } });
  });
  afterAll(async () => {
    process.env.LINEAR_WEBHOOK_SECRET = original;
    await deleteWorkspaceFixture(fx.workspace.id);
    await deleteWorkspaceFixture(other.workspace.id);
  });

  const req = (body: Record<string, unknown>, secret = APP_SECRET, signature?: string) => {
    const raw = JSON.stringify({ webhookTimestamp: Date.now(), ...body });
    return new NextRequest("http://test/api/webhooks/linear", {
      method: "POST",
      body: raw,
      headers: { "linear-signature": signature ?? signLinearPayload(raw, secret) },
    });
  };
  const jobs = (workspaceId: string) => prisma.job.findMany({ where: { workspaceId, type: "source.sync" } });

  it("rejects missing/wrong signatures and stale deliveries", async () => {
    const event = { action: "update", type: "Issue", organizationId: orgId, data: { id: "i1" } };
    expect((await POST(req(event, APP_SECRET, ""))).status).toBe(401);
    expect((await POST(req(event, "wrong"))).status).toBe(401);
    expect((await POST(req({ ...event, webhookTimestamp: Date.now() - 3600_000 }))).status).toBe(401);
    // A per-source secret only unlocks its own organization's sources.
    expect((await POST(req(event, SOURCE_SECRET))).status).toBe(401);
    expect(await jobs(fx.workspace.id)).toHaveLength(0);
  });

  it("removes deleted issues at once and queues hinted syncs for updates", async () => {
    await prisma.document.create({ data: { workspaceId: fx.workspace.id, sourceId: fx.source.id, externalId: "linear-issue-i1", title: "x" } });
    const res = await POST(req({ action: "remove", type: "Issue", organizationId: orgId, data: { id: "i1" } }));
    expect((await res.json()).data.deleted).toBe(1);

    await POST(req({ action: "update", type: "Issue", organizationId: orgId, data: { id: "i2" } }));
    await POST(req({ action: "create", type: "Comment", organizationId: orgId, data: { id: "c1", issueId: "i3" } }));
    const queued = await jobs(fx.workspace.id);
    expect(queued).toHaveLength(1);
    expect(queued[0].payload).toMatchObject({ trigger: "webhook", hint: { provider: "linear", issueIds: ["i2", "i3"] } });
    expect(await jobs(other.workspace.id)).toHaveLength(0);
  });

  it("accepts a per-source secret for its own organization", async () => {
    const res = await POST(req({ action: "update", type: "Document", organizationId: otherOrg, data: { id: "d1" } }, SOURCE_SECRET));
    expect(res.status).toBe(200);
    expect(await jobs(other.workspace.id)).toHaveLength(1);
  });
});
