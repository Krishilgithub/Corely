import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { POST } from "./route";

const SECRET = "slack_signing_secret_for_tests";
const original = process.env.SLACK_SIGNING_SECRET;

function request(body: unknown, options: { secret?: string; timestamp?: number; signature?: string } = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
  const signature = options.signature ?? `v0=${createHmac("sha256", options.secret ?? SECRET).update(`v0:${timestamp}:${raw}`).digest("hex")}`;
  return new NextRequest("http://test/api/webhooks/slack", {
    method: "POST",
    body: raw,
    headers: { "content-type": "application/json", "x-slack-request-timestamp": String(timestamp), "x-slack-signature": signature },
  });
}

describe("POST /api/webhooks/slack (no database)", () => {
  beforeAll(() => {
    process.env.SLACK_SIGNING_SECRET = SECRET;
  });
  afterAll(() => {
    process.env.SLACK_SIGNING_SECRET = original;
  });

  it("answers url_verification with the challenge", async () => {
    const res = await POST(request({ type: "url_verification", challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P", token: "x" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P" });
  });

  it("rejects bad signatures, wrong secrets and replayed (old) requests", async () => {
    const body = { type: "url_verification", challenge: "abc" };
    expect((await POST(request(body, { signature: "v0=deadbeef" }))).status).toBe(401);
    expect((await POST(request(body, { secret: "other" }))).status).toBe(401);
    expect((await POST(request(body, { timestamp: Math.floor(Date.now() / 1000) - 600 }))).status).toBe(401);
  });

  it("refuses requests when no signing secret is configured", async () => {
    delete process.env.SLACK_SIGNING_SECRET;
    try {
      expect((await POST(request({ type: "url_verification", challenge: "abc" }))).status).toBe(503);
    } finally {
      process.env.SLACK_SIGNING_SECRET = SECRET;
    }
  });
});

describeDb("POST /api/webhooks/slack (Postgres)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const teamId = `T${Date.now()}`;

  beforeAll(async () => {
    process.env.SLACK_SIGNING_SECRET = SECRET;
    process.env.SLACK_EVENTS_DEBOUNCE_MS = "20000";
    fx = await createWorkspaceFixture("slack");
    await prisma.source.update({ where: { id: fx.source.id }, data: { config: { teamId } } });
  });
  afterEach(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: fx.workspace.id } });
    await prisma.source.update({ where: { id: fx.source.id }, data: { syncCursor: {} } });
  });
  afterAll(async () => {
    process.env.SLACK_SIGNING_SECRET = original;
    await deleteWorkspaceFixture(fx.workspace.id);
  });

  const envelope = (event: Record<string, unknown>) => ({ type: "event_callback", team_id: teamId, event_id: "Ev1", event });

  it("records a thread reply as pending work and queues one debounced webhook sync", async () => {
    const reply = envelope({ type: "message", channel: "C1", ts: "1764400100.000200", thread_ts: "1764400000.000100", user: "U1", text: "hi" });
    const res = await POST(request(reply));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ status: "ok", sources: 1, failed: 0 });
    await POST(request(envelope({ type: "message", channel: "C1", ts: "1764400200.000300", user: "U1", text: "top level" })));

    const jobs = await prisma.job.findMany({ where: { workspaceId: fx.workspace.id, type: "source.sync" } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].payload).toMatchObject({ sourceId: fx.source.id, trigger: "webhook" });
    expect(jobs[0].runAt.getTime()).toBeGreaterThan(Date.now());
    const cursor = (await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor as { pending?: unknown[] };
    expect(cursor.pending).toEqual([
      { k: "thread", c: "C1", ts: "1764400000.000100" },
      { k: "day", c: "C1", v: "2025-11-29" },
    ]);
  });

  it("removes a deleted channel's documents at once", async () => {
    await prisma.document.create({
      data: { workspaceId: fx.workspace.id, sourceId: fx.source.id, externalId: "slack:C9:day:2026-11-01", title: "#gone · 2026-11-01" },
    });
    await prisma.document.create({
      data: { workspaceId: fx.workspace.id, sourceId: fx.source.id, externalId: "slack:C1:day:2026-11-01", title: "#eng · 2026-11-01" },
    });
    await POST(request(envelope({ type: "channel_deleted", channel: "C9" })));
    const left = await prisma.document.findMany({ where: { sourceId: fx.source.id }, select: { externalId: true } });
    expect(left.map(d => d.externalId)).toEqual(["slack:C1:day:2026-11-01"]);
  });

  it("ignores events from Slack workspaces no source is connected to", async () => {
    const res = await POST(request({ ...envelope({ type: "message", channel: "C1", ts: "1764400000.000100" }), team_id: "TUNKNOWN" }));
    expect((await res.json()).data).toMatchObject({ sources: 0 });
    expect(await prisma.job.count({ where: { workspaceId: fx.workspace.id } })).toBe(0);
  });
});
