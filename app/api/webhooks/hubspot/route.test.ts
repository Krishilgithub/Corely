import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { signHubSpotV3 } from "@/modules/sources/connectors/hubspot-webhooks";
import { POST } from "./route";

const SECRET = "hubspot-app-client-secret";
const URL_ = "http://test/api/webhooks/hubspot";

describeDb("POST /api/webhooks/hubspot (Postgres)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let other: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const portal = String(Math.floor(Math.random() * 1e9));
  const otherPortal = String(Number(portal) + 1);
  const original = process.env.HUBSPOT_CLIENT_SECRET;

  beforeAll(async () => {
    fx = await createWorkspaceFixture("hubspot");
    await prisma.source.update({ where: { id: fx.source.id }, data: { config: { hubspotPortalId: portal } } });
    other = await createWorkspaceFixture("hubspot");
    await prisma.source.update({ where: { id: other.source.id }, data: { config: { hubspotPortalId: otherPortal } } });
    process.env.HUBSPOT_CLIENT_SECRET = SECRET;
  });
  afterEach(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: { in: [fx.workspace.id, other.workspace.id] } } });
    process.env.HUBSPOT_CLIENT_SECRET = SECRET;
  });
  afterAll(async () => {
    process.env.HUBSPOT_CLIENT_SECRET = original;
    await deleteWorkspaceFixture(fx.workspace.id);
    await deleteWorkspaceFixture(other.workspace.id);
  });

  const req = (events: unknown, opts: { secret?: string; timestamp?: number; signature?: string } = {}) => {
    const raw = JSON.stringify(events);
    const timestamp = String(opts.timestamp ?? Date.now());
    const signature = opts.signature ?? signHubSpotV3({ method: "POST", uri: URL_, body: raw, timestamp, secret: opts.secret ?? SECRET });
    return new NextRequest(URL_, {
      method: "POST",
      body: raw,
      headers: { "x-hubspot-signature-v3": signature, "x-hubspot-request-timestamp": timestamp, "content-type": "application/json" },
    });
  };
  const jobs = (workspaceId: string) => prisma.job.findMany({ where: { workspaceId, type: "source.sync" } });

  it("rejects missing/wrong signatures, stale timestamps, and answers 503 when not configured", async () => {
    const events = [{ portalId: Number(portal), subscriptionType: "deal.propertyChange", objectId: 1 }];
    expect((await POST(req(events, { signature: "" }))).status).toBe(401);
    expect((await POST(req(events, { secret: "wrong" }))).status).toBe(401);
    expect((await POST(req(events, { timestamp: Date.now() - 10 * 60_000 }))).status).toBe(401);
    expect(await jobs(fx.workspace.id)).toHaveLength(0);
    delete process.env.HUBSPOT_CLIENT_SECRET;
    expect((await POST(req(events))).status).toBe(503);
  });

  it("deletes removed records at once and queues one hinted sync per portal's sources", async () => {
    await prisma.document.create({ data: { workspaceId: fx.workspace.id, sourceId: fx.source.id, externalId: "hubspot-contacts-11", title: "x" } });
    await prisma.document.create({ data: { workspaceId: other.workspace.id, sourceId: other.source.id, externalId: "hubspot-contacts-11", title: "x" } });
    const res = await POST(req([
      { portalId: Number(portal), subscriptionType: "contact.deletion", objectId: 11 },
      { portalId: Number(portal), subscriptionType: "deal.propertyChange", objectId: 900 },
    ]));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ deleted: 1, queued: 1, sources: 1 });
    // Another portal's document with the same id is untouched.
    expect(await prisma.document.count({ where: { sourceId: other.source.id } })).toBe(1);

    await POST(req([{ portalId: Number(portal), subscriptionType: "object.creation", objectTypeId: "0-5", objectId: 30 }]));
    const queued = await jobs(fx.workspace.id);
    expect(queued).toHaveLength(1);
    expect(queued[0].payload).toMatchObject({ trigger: "webhook", hint: { provider: "hubspot", objects: { deals: ["900"], tickets: ["30"] } } });
    expect(await jobs(other.workspace.id)).toHaveLength(0);
  });

  it("refuses bodies that are not an event array", async () => {
    expect((await POST(req({ portalId: 1 }))).status).toBe(400);
  });
});
