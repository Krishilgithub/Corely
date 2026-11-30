import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;

import { describeDb } from "@/lib/test-utils";
import { planIntercomEvent, signIntercomPayload, verifyIntercomSignature } from "./intercom-webhooks";
import { intercomClient } from "./intercom-client";
import { intercomConversationChunks, teammateAccess } from "./intercom";
import { htmlToText } from "./zendesk-intercom-common";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0.01));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Intercom helpers", () => {
  it("verifies X-Hub-Signature (sha1 HMAC with the client secret)", () => {
    const raw = JSON.stringify({ topic: "ping" });
    expect(signIntercomPayload(raw, "s")).toMatch(/^sha1=[0-9a-f]{40}$/);
    expect(verifyIntercomSignature(raw, signIntercomPayload(raw, "s"), "s")).toBe(true);
    expect(verifyIntercomSignature(raw, signIntercomPayload(raw, "other"), "s")).toBe(false);
    expect(verifyIntercomSignature(`${raw}x`, signIntercomPayload(raw, "s"), "s")).toBe(false);
    expect(verifyIntercomSignature(raw, null, "s")).toBe(false);
    expect(verifyIntercomSignature(raw, signIntercomPayload(raw, "s"), undefined)).toBe(false);
  });

  it("plans conversation topics", () => {
    expect(planIntercomEvent({ topic: "conversation.admin.replied", data: { item: { type: "conversation", id: "123" } } })).toEqual({ deleteConversationIds: [], hint: { provider: "intercom", conversationIds: ["123"] } });
    expect(planIntercomEvent({ topic: "conversation.deleted", data: { item: { type: "conversation", id: 77 } } })).toEqual({ deleteConversationIds: ["77"], hint: null });
    expect(planIntercomEvent({ topic: "ping", data: { item: { id: "1" } } })).toBeNull();
    expect(planIntercomEvent({ topic: "conversation.user.created", data: { item: { type: "conversation", id: "../x" } } })).toBeNull();
  });

  it("turns HTML bodies into text and splits teammate notes from replies", () => {
    expect(htmlToText('<p>Hi&nbsp;<b>there</b></p><ul><li>one</li></ul><a href="https://x.test">docs</a> &#8212; ok')).toBe("Hi there\n\n- one\n\ndocs (https://x.test) — ok");
    const admins = new Map([["9", { id: "9", name: "Tess", email: "tess@acme.test" }]]);
    const { publicChunks, noteChunks } = intercomConversationChunks(
      {
        id: "1",
        updated_at: 1764500000,
        created_at: 1764400000,
        state: "open",
        admin_assignee_id: 9,
        source: { id: "s1", subject: "", body: "<p>My export fails</p>", author: { type: "user", id: "u1", name: "Cara", email: "cara@client.test" } },
        conversation_parts: {
          conversation_parts: [
            { id: "p1", part_type: "comment", body: "<p>Looking into it</p>", created_at: 1764410000, author: { type: "admin", id: "9", name: "Tess" } },
            { id: "p2", part_type: "note", body: "<p>Known bug ENG-12</p>", created_at: 1764420000, author: { type: "admin", id: "9" } },
            { id: "p3", part_type: "assignment", body: null, created_at: 1764430000, author: { type: "admin", id: "9" } },
          ],
        },
      },
      admins
    );
    expect(publicChunks[0].content).toContain("Intercom conversation: My export fails");
    expect(publicChunks[0].content).toContain("Assignee: Tess");
    expect(publicChunks.map(c => c.content).join("\n")).not.toContain("ENG-12");
    expect(publicChunks).toHaveLength(3);
    expect(publicChunks[2].sourceUpdatedAt?.getTime()).toBe(1764410000 * 1000);
    expect(noteChunks[1].content).toContain("Tess (teammate) added an internal note:\nKnown bug ENG-12");
    expect(teammateAccess([{ id: "9", email: "Tess@Acme.test" }], null).principals).toEqual([
      { type: "external_user", provider: "intercom", id: "9" },
      { type: "email", id: "tess@acme.test" },
    ]);
  });

  it("refuses API hosts outside Intercom's regions", () => {
    expect(() => intercomClient("https://evil.example", "t")).toThrow(/Unknown Intercom API host/);
  });
});

function fakeIntercom(appId: string) {
  const state = { requests: [] as Array<{ method: string; url: string; body?: Record<string, unknown> }>, deleted: new Set<string>() };
  const conv = (id: string, updated: number, withNote = false) => ({
    type: "conversation",
    id,
    title: `Question ${id}`,
    created_at: updated - 100,
    updated_at: updated,
    state: "open",
    source: { id: `s${id}`, body: `<p>Body ${id}</p>`, author: { type: "user", id: "u1", name: "Cara", email: "cara@client.test" } },
    conversation_parts: {
      conversation_parts: [
        { id: `p${id}`, part_type: "comment", body: `<p>Reply ${id}</p>`, created_at: updated - 50, author: { type: "admin", id: "9", name: "Tess" } },
        ...(withNote ? [{ id: `n${id}`, part_type: "note", body: `<p>Secret note ${id}</p>`, created_at: updated - 40, author: { type: "admin", id: "9", name: "Tess" } }] : []),
      ],
    },
  });
  const conversations = [conv("101", 1795000000, true), conv("102", 1795050000), conv("103", 1795060000)];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    state.requests.push({ method, url: url.toString(), body });
    expect(url.origin).toBe("https://api.intercom.io");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer ic-token");
    expect(headers.get("intercom-version")).toBe("2.11");
    const p = url.pathname;
    if (p === "/me") return json({ type: "admin", id: "9", email: "tess@acme.test", name: "Tess", app: { id_code: appId, name: "Acme" } });
    if (p === "/admins") return json({ admins: [{ id: "9", email: "tess@acme.test", name: "Tess" }, { id: "10", email: "uma@acme.test", name: "Uma" }] });
    if (p === "/conversations/search") {
      const q = body!.query as { field: string; operator: string; value: unknown };
      if (q.field === "id") {
        const ids = q.value as string[];
        return json({ conversations: conversations.filter(c => ids.includes(c.id) && !state.deleted.has(c.id)).map(c => ({ id: c.id })) });
      }
      const since = q.value as number;
      const hits = conversations.filter(c => c.updated_at > since && !state.deleted.has(c.id));
      // Two per page, to exercise starting_after.
      const after = (body!.pagination as { starting_after?: string }).starting_after;
      const start = after ? Number(after) : 0;
      const slice = hits.slice(start, start + 2);
      return json({ conversations: slice.map(c => ({ id: c.id, updated_at: c.updated_at })), pages: { next: hits.length > start + 2 ? { starting_after: String(start + 2) } : null } });
    }
    const m = /^\/conversations\/(\d+)$/.exec(p);
    if (m) {
      expect(url.searchParams.get("display_as")).toBe("plaintext");
      const c = conversations.find(x => x.id === m[1]);
      return c && !state.deleted.has(c.id) ? json(c) : json({ errors: [{ code: "not_found" }] }, 404);
    }
    if (p === "/articles") return json({ data: [{ id: 5, title: "FAQ", body: "<p>Answer</p>", state: "published", updated_at: 1764000000, url: "https://help.acme.test/5" }, { id: 6, title: "Draft", body: "<p>WIP</p>", state: "draft", updated_at: 1764000000 }], pages: { total_pages: 1 } });
    if (p === "/companies/list") return json({ data: [{ id: "co1", name: "Client Co", plan: { name: "Pro" }, user_count: 12, updated_at: 1764000000, custom_attributes: { tier: "gold" } }], pages: { total_pages: 1 } });
    return json({ errors: [{ code: "unexpected", message: `${method} ${p}` }] }, 500);
  };
  return { state, fetch: vi.fn(fetchImpl), conversations };
}

describeDb("Intercom sync and webhooks (Postgres, mocked API)", () => {
  let prisma: typeof import("@/lib/db").prisma;
  let fx: Awaited<ReturnType<typeof import("@/lib/jobs/test-fixtures").createWorkspaceFixture>>;
  const appId = `app${randomUUID().slice(0, 8)}`;
  const originalSecret = process.env.INTERCOM_CLIENT_SECRET;

  beforeAll(async () => {
    prisma = (await import("@/lib/db")).prisma;
    const { encrypt } = await import("@/lib/crypto");
    const { createWorkspaceFixture } = await import("@/lib/jobs/test-fixtures");
    fx = await createWorkspaceFixture("intercom");
    await prisma.source.update({ where: { id: fx.source.id }, data: { accessToken: encrypt("ic-token"), config: { intercomAppId: appId, intercomApiBase: "https://api.intercom.io" } } });
    process.env.INTERCOM_CLIENT_SECRET = "ic-client-secret";
  });
  beforeEach(() => {
    embed.mockReset();
    embed.mockImplementation(fakeVectors);
  });
  afterAll(async () => {
    process.env.INTERCOM_CLIENT_SECRET = originalSecret;
    await prisma.externalIdentity.deleteMany({ where: { provider: "intercom", externalId: "9", userId: fx.user.id } });
    const { deleteWorkspaceFixture } = await import("@/lib/jobs/test-fixtures");
    await deleteWorkspaceFixture(fx.workspace.id);
  });

  const docs = () => prisma.document.findMany({ where: { sourceId: fx.source.id }, include: { access: true, chunks: true }, orderBy: { externalId: "asc" } });

  it("indexes conversations by updated_at cursor with per-part chunks, notes for teammates only, then reconciles deletions", async () => {
    const { startSyncRun, finishSyncRun } = await import("@/modules/sources/pipeline");
    const { runIntercomSync, readIntercomCursor } = await import("./intercom");
    const ic = fakeIntercom(appId);
    const run = await startSyncRun({ sourceId: fx.source.id, trigger: "connect" });
    expect(await runIntercomSync(fx.source.id, { runId: run.id, trigger: "connect" }, { fetch: ic.fetch as unknown as typeof fetch, now: () => 1795100000_000 })).toEqual({ status: "succeeded" });
    await finishSyncRun(run.id, { status: "succeeded" });

    let all = await docs();
    expect(all.map(d => d.externalId)).toEqual([
      "intercom-article-5",
      "intercom-article-6",
      "intercom-company-co1",
      "intercom-conversation-101",
      "intercom-conversation-101-notes",
      "intercom-conversation-102",
      "intercom-conversation-103",
    ]);
    const c101 = all.find(d => d.externalId === "intercom-conversation-101")!;
    expect(c101.aclMode).toBe("source");
    expect(c101.chunks).toHaveLength(3); // header, opening message, reply
    expect(c101.rawContent).not.toContain("Secret note");
    expect(c101.url).toBe(`https://app.intercom.com/a/apps/${appId}/inbox/inbox/conversation/101`);
    const notes = all.find(d => d.externalId === "intercom-conversation-101-notes")!;
    expect(notes.aclMode).toBe("restricted");
    expect(notes.access.map(a => `${a.principalType}:${a.principalId}`).sort()).toEqual(["email:tess@acme.test", "email:uma@acme.test", "external_user:10", "external_user:9"]);
    expect(all.find(d => d.externalId === "intercom-article-6")!.aclMode).toBe("restricted");
    expect(all.find(d => d.externalId === "intercom-company-co1")!.rawContent).toContain("Plan: Pro");

    const src = await prisma.source.findUnique({ where: { id: fx.source.id } });
    expect(readIntercomCursor(src!.syncCursor).conversations).toEqual({ since: 1795060000 });
    expect(src!.config).toMatchObject({ intercomAdminId: "9", intercomAppId: appId });
    const searches = ic.state.requests.filter(r => r.url.endsWith("/conversations/search") && (r.body!.query as { field: string }).field === "updated_at");
    expect(searches.map(s => (s.body!.pagination as { starting_after?: string }).starting_after ?? null)).toEqual([null, "2"]);

    // Next run: only newer conversations are searched; one deleted conversation is removed by the reconcile.
    ic.state.requests.length = 0;
    ic.state.deleted.add("102");
    const run2 = await startSyncRun({ sourceId: fx.source.id, trigger: "manual" });
    await runIntercomSync(fx.source.id, { runId: run2.id, trigger: "manual" }, { fetch: ic.fetch as unknown as typeof fetch, now: () => 1795100000_000 });
    await finishSyncRun(run2.id, { status: "succeeded" });
    const search = ic.state.requests.find(r => r.url.endsWith("/conversations/search"))!;
    expect(search.body!.query).toEqual({ field: "updated_at", operator: ">", value: 1795060000 });
    expect(ic.state.requests.some(r => /\/conversations\/10\d\?/.test(r.url))).toBe(false); // nothing changed: no refetch
    all = await docs();
    expect(all.map(d => d.externalId)).not.toContain("intercom-conversation-102");
    expect(all.map(d => d.externalId)).toContain("intercom-conversation-101-notes");
  });

  it("POST /api/webhooks/intercom verifies the signature, deletes at once and queues hinted syncs", async () => {
    const { POST } = await import("@/app/api/webhooks/intercom/route");
    const send = (body: unknown, secret = "ic-client-secret") => {
      const raw = JSON.stringify(body);
      return POST(new NextRequest("http://test/api/webhooks/intercom", { method: "POST", body: raw, headers: { "x-hub-signature": signIntercomPayload(raw, secret) } }));
    };
    const replied = { type: "notification_event", topic: "conversation.user.replied", app_id: appId, data: { item: { type: "conversation", id: "101" } } };
    expect((await send(replied, "wrong")).status).toBe(401);
    expect(await prisma.job.count({ where: { workspaceId: fx.workspace.id, type: "source.sync" } })).toBe(0);

    expect((await send({ type: "notification_event", topic: "ping", app_id: appId, data: { item: { type: "ping" } } })).status).toBe(200);
    expect((await send(replied)).status).toBe(200);
    expect((await send({ ...replied, app_id: "someone-else" })).status).toBe(200);
    const jobs = await prisma.job.findMany({ where: { workspaceId: fx.workspace.id, type: "source.sync" } });
    expect(jobs).toHaveLength(1);
    expect((jobs[0].payload as { hint: unknown }).hint).toEqual({ provider: "intercom", conversationIds: ["101"] });

    const res = await send({ type: "notification_event", topic: "conversation.deleted", app_id: appId, data: { item: { type: "conversation", id: "101" } } });
    expect(await res.json()).toMatchObject({ data: { deleted: 2 } });
    expect((await docs()).map(d => d.externalId).filter(id => id.includes("conversation-101"))).toEqual([]);
    await prisma.job.deleteMany({ where: { workspaceId: fx.workspace.id } });
  });
});
