import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.BOX_CLIENT_ID = "box-client";
process.env.BOX_CLIENT_SECRET = "box-secret";

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { POST } from "@/app/api/webhooks/box/route";
import { BOX_OAUTH, providerClientForSource } from "./asana-dropbox-box-oauth";
import { BOX_HOOKS_KEY, BOX_TRIGGERS, ensureBoxWebhooks, planBoxWebhook, readBoxHooks, signBoxPayload, verifyBoxSignature } from "./box-webhooks";

const keys = { primary: "primary-key", secondary: "secondary-key" };

describe("Box webhook signatures and plans", () => {
  const body = JSON.stringify({ trigger: "FILE.UPLOADED", source: { id: "1", type: "file" } });
  const ts = new Date().toISOString();

  it("accepts either key, refuses wrong keys and stale timestamps", () => {
    const primary = signBoxPayload(body, ts, keys.primary);
    const secondary = signBoxPayload(body, ts, keys.secondary);
    expect(verifyBoxSignature({ rawBody: body, timestamp: ts, primary, secondary, keys })).toBe(true);
    // Primary key rotated: the secondary still verifies.
    expect(verifyBoxSignature({ rawBody: body, timestamp: ts, primary: "bogus", secondary, keys })).toBe(true);
    expect(verifyBoxSignature({ rawBody: body, timestamp: ts, primary, secondary: null, keys: { primary: keys.primary, secondary: null } })).toBe(true);
    expect(verifyBoxSignature({ rawBody: `${body} `, timestamp: ts, primary, secondary, keys })).toBe(false);
    expect(verifyBoxSignature({ rawBody: body, timestamp: ts, primary: signBoxPayload(body, ts, "nope"), secondary: null, keys })).toBe(false);
    const old = new Date(Date.now() - 11 * 60_000).toISOString();
    expect(verifyBoxSignature({ rawBody: body, timestamp: old, primary: signBoxPayload(body, old, keys.primary), secondary: null, keys })).toBe(false);
    expect(verifyBoxSignature({ rawBody: body, timestamp: null, primary, secondary, keys })).toBe(false);
    expect(verifyBoxSignature({ rawBody: body, timestamp: ts, primary, secondary, keys: { primary: null, secondary: null } })).toBe(false);
  });

  it("plans deliveries: trash removes, collaborations re-walk their folder", () => {
    expect(planBoxWebhook({ trigger: "FILE.TRASHED", source: { id: "f1", type: "file" } })).toMatchObject({ trashedFileIds: ["f1"], hint: null });
    expect(planBoxWebhook({ trigger: "FOLDER.DELETED", source: { id: "d1", type: "folder" } })).toMatchObject({ trashedFolderIds: ["d1"] });
    expect(planBoxWebhook({ trigger: "FILE.UPLOADED", source: { id: "f2", type: "file" } }).hint).toEqual({ provider: "box", fileIds: ["f2"] });
    expect(planBoxWebhook({ trigger: "COLLABORATION.CREATED", source: { id: "c1", type: "collaboration", item: { id: "d2", type: "folder" } } }).hint).toEqual({ provider: "box", folderIds: ["d2"] });
    expect(planBoxWebhook({ trigger: "WEBHOOK.DELETED", source: { id: "w", type: "webhook" } }).hint).toBeNull();
  });
});

describeDb("Box webhooks (Postgres)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const saved = { p: process.env.BOX_WEBHOOK_PRIMARY_KEY, s: process.env.BOX_WEBHOOK_SECONDARY_KEY, url: process.env.NEXT_PUBLIC_APP_URL };

  beforeAll(async () => {
    process.env.BOX_WEBHOOK_PRIMARY_KEY = keys.primary;
    process.env.BOX_WEBHOOK_SECONDARY_KEY = keys.secondary;
    process.env.NEXT_PUBLIC_APP_URL = "https://corely.example.test";
    fx = await createWorkspaceFixture("box");
    await prisma.source.update({
      where: { id: fx.source.id },
      data: { accessToken: encrypt("box-token"), config: { [BOX_HOOKS_KEY]: { F1: { webhookId: "wh-1" } } } },
    });
  });
  afterEach(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: fx.workspace.id } });
  });
  afterAll(async () => {
    process.env.BOX_WEBHOOK_PRIMARY_KEY = saved.p;
    process.env.BOX_WEBHOOK_SECONDARY_KEY = saved.s;
    process.env.NEXT_PUBLIC_APP_URL = saved.url;
    await deleteWorkspaceFixture(fx.workspace.id);
  });

  const deliver = (payload: unknown, opts: { source?: string; key?: string } = {}) => {
    const body = JSON.stringify(payload);
    const ts = new Date().toISOString();
    return POST(
      new NextRequest(`https://x.test/api/webhooks/box?source=${opts.source ?? fx.source.id}`, {
        method: "POST",
        body,
        headers: { "box-delivery-timestamp": ts, "box-signature-primary": signBoxPayload(body, ts, opts.key ?? keys.primary), "box-signature-version": "1" },
      })
    );
  };

  it("refuses unsigned deliveries and webhooks this source did not create", async () => {
    expect((await deliver({ trigger: "FILE.UPLOADED", webhook: { id: "wh-1" }, source: { id: "f1", type: "file" } }, { key: "wrong" })).status).toBe(401);
    expect((await deliver({ trigger: "FILE.UPLOADED", webhook: { id: "wh-other" }, source: { id: "f1", type: "file" } })).status).toBe(404);
    expect((await deliver({ trigger: "FILE.UPLOADED", webhook: { id: "wh-1" }, source: { id: "f1", type: "file" } }, { source: "not-a-uuid" })).status).toBe(404);
    expect(await prisma.job.count({ where: { workspaceId: fx.workspace.id } })).toBe(0);
  });

  it("removes trashed files and folders at once and queues hinted syncs", async () => {
    await prisma.document.createMany({
      data: [
        { workspaceId: fx.workspace.id, sourceId: fx.source.id, externalId: "box-file-f1", title: "a", indexStatus: "indexed", metadata: { folderIds: ["0", "F1"] } },
        { workspaceId: fx.workspace.id, sourceId: fx.source.id, externalId: "box-file-f2", title: "b", indexStatus: "indexed", metadata: { folderIds: ["0", "F1", "F9"] } },
        { workspaceId: fx.workspace.id, sourceId: fx.source.id, externalId: "box-file-f3", title: "c", indexStatus: "indexed", metadata: { folderIds: ["0", "F2"] } },
      ],
    });
    expect((await deliver({ trigger: "FILE.TRASHED", webhook: { id: "wh-1" }, source: { id: "f1", type: "file" } })).status).toBe(200);
    expect((await deliver({ trigger: "FOLDER.TRASHED", webhook: { id: "wh-1" }, source: { id: "F9", type: "folder" } })).status).toBe(200);
    expect((await prisma.document.findMany({ where: { sourceId: fx.source.id } })).map(d => d.externalId)).toEqual(["box-file-f3"]);

    await deliver({ trigger: "FILE.UPLOADED", webhook: { id: "wh-1" }, source: { id: "f4", type: "file" } });
    await deliver({ trigger: "FOLDER.RENAMED", webhook: { id: "wh-1" }, source: { id: "F2", type: "folder" } });
    const jobs = await prisma.job.findMany({ where: { workspaceId: fx.workspace.id, type: "source.sync" } });
    expect(jobs).toHaveLength(1);
    expect((jobs[0].payload as { hint?: unknown }).hint).toEqual({ provider: "box", fileIds: ["f4"], folderIds: ["F2"] });
  });

  it("ensureBoxWebhooks creates hooks per top-level folder, reuses one on 409, and deletes stale ones", async () => {
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    const address = `https://corely.example.test/api/webhooks/box?source=${fx.source.id}`;
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input));
      const method = init?.method ?? "GET";
      calls.push({ method, path: u.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === "POST") {
        const target = JSON.parse(String(init!.body)).target.id;
        return target === "F2" ? new Response(JSON.stringify({ code: "conflict" }), { status: 409 }) : new Response(JSON.stringify({ id: `wh-${target}` }), { status: 201 });
      }
      if (method === "GET" && u.pathname === "/2.0/webhooks") return new Response(JSON.stringify({ entries: [{ id: "wh-existing", target: { id: "F2", type: "folder" } }] }));
      if (method === "GET" && u.pathname === "/2.0/webhooks/wh-existing") return new Response(JSON.stringify({ id: "wh-existing", address }));
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const client = await providerClientForSource(BOX_OAUTH, fx.source.id, { fetch: fakeFetch, sleep: async () => {} });
    await ensureBoxWebhooks({ sourceId: fx.source.id, client, folderIds: ["F2", "F3"] });
    const created = calls.find(c => c.method === "POST" && (c.body as { target: { id: string } }).target.id === "F3")!;
    expect(created.body).toEqual({ target: { id: "F3", type: "folder" }, address, triggers: BOX_TRIGGERS });
    expect(calls.some(c => c.method === "DELETE" && c.path === "/2.0/webhooks/wh-1")).toBe(true);
    const hooks = readBoxHooks((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).config);
    expect(Object.fromEntries(Object.entries(hooks).map(([k, v]) => [k, v.webhookId]))).toEqual({ F2: "wh-existing", F3: "wh-F3" });
  });
});
