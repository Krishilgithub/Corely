import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.ASANA_CLIENT_ID = "asana-client";
process.env.ASANA_CLIENT_SECRET = "asana-secret";

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { publicSourceConfig } from "@/app/api/sources/public-config";
import { POST } from "@/app/api/webhooks/asana/route";
import { providerClientForSource, ASANA_OAUTH } from "./asana-dropbox-box-oauth";
import {
  acceptAsanaHandshake,
  ensureAsanaWebhooks,
  hashHandshakeToken,
  planAsanaWebhook,
  readAsanaHooks,
  signAsanaPayload,
  verifyAsanaSignature,
  ASANA_HOOKS_KEY,
} from "./asana-webhooks";

describe("Asana webhook signatures and plans", () => {
  it("verifies X-Hook-Signature in constant time", () => {
    const body = JSON.stringify({ events: [] });
    const sig = signAsanaPayload(body, "s3cret");
    expect(verifyAsanaSignature(body, sig, "s3cret")).toBe(true);
    expect(verifyAsanaSignature(body, sig.toUpperCase(), "s3cret")).toBe(true);
    expect(verifyAsanaSignature(`${body} `, sig, "s3cret")).toBe(false);
    expect(verifyAsanaSignature(body, sig, "other")).toBe(false);
    expect(verifyAsanaSignature(body, null, "s3cret")).toBe(false);
    expect(verifyAsanaSignature(body, sig, null)).toBe(false);
  });
  it("deletes deleted tasks and hints the rest", () => {
    const plan = planAsanaWebhook("p1", [
      { action: "deleted", resource: { gid: "t1", resource_type: "task" } },
      { action: "added", resource: { gid: "s1", resource_type: "story" }, parent: { gid: "t2", resource_type: "task" } },
      { action: "changed", resource: { gid: "t3", resource_type: "task" } },
      { action: "changed", resource: { gid: "a1", resource_type: "attachment" } },
    ]);
    expect(plan.deletedTaskGids).toEqual(["t1"]);
    expect(plan.hint).toEqual({ provider: "asana", taskGids: ["t2", "t3"], projectGids: ["p1"] });
    expect(planAsanaWebhook("p1", []).hint).toBeNull(); // heartbeat
  });
});

describeDb("Asana webhooks (Postgres)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const token = "one-time-token";
  const original = process.env.NEXT_PUBLIC_APP_URL;

  beforeAll(async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://corely.example.test";
    fx = await createWorkspaceFixture("asana");
    await prisma.source.update({ where: { id: fx.source.id }, data: { accessToken: encrypt("asana-token") } });
  });
  afterEach(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: fx.workspace.id } });
  });
  afterAll(async () => {
    process.env.NEXT_PUBLIC_APP_URL = original;
    await deleteWorkspaceFixture(fx.workspace.id);
  });

  const expectHandshake = (projectGid: string, requestedAt = new Date().toISOString()) =>
    prisma.source.update({
      where: { id: fx.source.id },
      data: { config: { [ASANA_HOOKS_KEY]: { [projectGid]: { handshakeToken: hashHandshakeToken(token), requestedAt } } } },
    });
  const hooks = async () => readAsanaHooks((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).config);
  const url = (project: string, t = token) => `https://corely.example.test/api/webhooks/asana?source=${fx.source.id}&project=${project}&token=${t}`;

  it("accepts a handshake only with the pending one-time token, once, and within 10 minutes", async () => {
    await expectHandshake("111");
    expect(await acceptAsanaHandshake({ sourceId: fx.source.id, projectGid: "111", token: "wrong", secret: "s" })).toBe(false);
    expect(await acceptAsanaHandshake({ sourceId: fx.source.id, projectGid: "222", token, secret: "s" })).toBe(false);
    expect(await acceptAsanaHandshake({ sourceId: fx.source.id, projectGid: "111", token, secret: "hook-secret" })).toBe(true);
    const entry = (await hooks())["111"];
    expect(entry.handshakeToken).toBeUndefined();
    expect(decrypt(entry.hookSecret!)).toBe("hook-secret");
    // Replaying the handshake cannot replace the secret.
    expect(await acceptAsanaHandshake({ sourceId: fx.source.id, projectGid: "111", token, secret: "attacker" })).toBe(false);
    // Secrets never leave the server.
    expect(JSON.stringify(publicSourceConfig((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).config))).not.toContain(entry.hookSecret!);

    await expectHandshake("111", new Date(Date.now() - 11 * 60_000).toISOString());
    expect(await acceptAsanaHandshake({ sourceId: fx.source.id, projectGid: "111", token, secret: "late" })).toBe(false);
  });

  it("route: echoes X-Hook-Secret for a valid handshake and refuses others", async () => {
    await expectHandshake("333");
    const bad = await POST(new NextRequest(url("333", "nope"), { method: "POST", headers: { "x-hook-secret": "abc" } }));
    expect(bad.status).toBe(401);
    const ok = await POST(new NextRequest(url("333"), { method: "POST", headers: { "x-hook-secret": "abc" } }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("x-hook-secret")).toBe("abc");
    expect((await POST(new NextRequest(url("not-a-gid"), { method: "POST", headers: { "x-hook-secret": "abc" } }))).status).toBe(404);
  });

  it("route: checks X-Hook-Signature, deletes deleted tasks and queues a hinted sync", async () => {
    await prisma.document.create({
      data: { workspaceId: fx.workspace.id, sourceId: fx.source.id, externalId: "asana-task-77", title: "Old", indexStatus: "indexed" },
    });
    const body = JSON.stringify({
      events: [
        { action: "deleted", resource: { gid: "77", resource_type: "task" } },
        { action: "changed", resource: { gid: "78", resource_type: "task" } },
      ],
    });
    const post = (signature: string) => POST(new NextRequest(url("333"), { method: "POST", body, headers: { "x-hook-signature": signature } }));
    expect((await post(signAsanaPayload(body, "wrong"))).status).toBe(401);
    expect((await post("")).status).toBe(401);
    expect(await prisma.document.count({ where: { sourceId: fx.source.id } })).toBe(1);

    const res = await post(signAsanaPayload(body, "abc"));
    expect(res.status).toBe(200);
    expect(await prisma.document.count({ where: { sourceId: fx.source.id } })).toBe(0);
    const jobs = await prisma.job.findMany({ where: { workspaceId: fx.workspace.id, type: "source.sync" } });
    expect(jobs).toHaveLength(1);
    expect((jobs[0].payload as { hint?: unknown }).hint).toEqual({ provider: "asana", taskGids: ["78"], projectGids: ["333"] });
  });

  it("ensureAsanaWebhooks creates hooks through the handshake and removes those of dropped projects", async () => {
    await prisma.source.update({ where: { id: fx.source.id }, data: { config: { [ASANA_HOOKS_KEY]: { old: { webhookGid: "wh-old", hookSecret: encrypt("x") } } } } });
    const calls: string[] = [];
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input));
      calls.push(`${init?.method ?? "GET"} ${u.pathname}`);
      if (init?.method === "POST" && u.pathname.endsWith("/webhooks")) {
        const target = new URL(JSON.parse(String(init.body)).data.target);
        // Asana performs the handshake before answering the create call.
        const accepted = await acceptAsanaHandshake({
          sourceId: target.searchParams.get("source")!,
          projectGid: target.searchParams.get("project")!,
          token: target.searchParams.get("token"),
          secret: "fresh-secret",
        });
        return new Response(JSON.stringify(accepted ? { data: { gid: "wh-new" } } : { errors: [{ message: "handshake failed" }] }), { status: accepted ? 201 : 400 });
      }
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const client = await providerClientForSource(ASANA_OAUTH, fx.source.id, { fetch: fakeFetch, sleep: async () => {} });
    await ensureAsanaWebhooks({ sourceId: fx.source.id, client, projects: [{ gid: "444", name: "Live" }, { gid: "555", name: "Archived", archived: true }] });
    expect(calls).toContain("DELETE /api/1.0/webhooks/wh-old");
    const h = await hooks();
    expect(Object.keys(h)).toEqual(["444"]);
    expect(h["444"].webhookGid).toBe("wh-new");
    expect(decrypt(h["444"].hookSecret!)).toBe("fresh-secret");
    expect(h["444"].handshakeToken).toBeUndefined();
  });
});
