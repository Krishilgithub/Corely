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
import { normalizeZendeskSubdomain, zendeskClient } from "./zendesk-client";
import { planZendeskEvent, signZendeskPayload, verifyZendeskSignature, mergeZendeskHints } from "./zendesk-webhooks";
import { agentAccess, articleAccess, zendeskTicketChunks, type ZendeskUser } from "./zendesk";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0.01));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Zendesk helpers", () => {
  it("verifies X-Zendesk-Webhook-Signature over timestamp + body, and refuses stale deliveries", () => {
    const raw = JSON.stringify({ ticket_id: "42" });
    const ts = new Date().toISOString();
    const sig = signZendeskPayload(raw, ts, "secret");
    expect(verifyZendeskSignature(raw, sig, ts, "secret")).toBe(true);
    expect(verifyZendeskSignature(raw, sig, ts, "other")).toBe(false);
    expect(verifyZendeskSignature(`${raw} `, sig, ts, "secret")).toBe(false);
    const old = new Date(Date.now() - 3600_000).toISOString();
    expect(verifyZendeskSignature(raw, signZendeskPayload(raw, old, "secret"), old, "secret")).toBe(false);
    expect(verifyZendeskSignature(raw, sig, null, "secret")).toBe(false);
    expect(verifyZendeskSignature(raw, sig, "not-a-date", "secret")).toBe(false);
  });

  it("plans ticket and article events and merges hints", () => {
    expect(planZendeskEvent({ ticket_id: "42" })).toEqual({ provider: "zendesk", ticketIds: [42] });
    expect(planZendeskEvent({ type: "zen:event-type:article.published", detail: { id: "9001" } })).toEqual({ provider: "zendesk", articleIds: [9001] });
    expect(planZendeskEvent({ ticket_id: "42; drop" })).toBeNull();
    expect(planZendeskEvent({ type: "zen:event-type:user.created", detail: { id: "1" } })).toBeNull();
    expect(mergeZendeskHints({ provider: "zendesk", ticketIds: [1] }, { provider: "zendesk", ticketIds: [2], articleIds: [3] })).toEqual({ provider: "zendesk", ticketIds: [1, 2], articleIds: [3] });
  });

  it("only accepts real Zendesk subdomains and never follows links to other hosts", async () => {
    expect(normalizeZendeskSubdomain("Acme")).toBe("acme");
    expect(normalizeZendeskSubdomain("https://acme.zendesk.com/agent/tickets/1")).toBe("acme");
    expect(normalizeZendeskSubdomain("evil.com/x")).toBeNull();
    expect(normalizeZendeskSubdomain("a..b")).toBeNull();
    expect(normalizeZendeskSubdomain("")).toBeNull();
    const fetchMock = vi.fn(async () => json({}));
    const client = zendeskClient("acme", async () => "t", { fetch: fetchMock as unknown as typeof fetch });
    await expect(client.get("https://evil.example/api/v2/tickets.json")).rejects.toThrow(/another host/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("splits internal notes from public replies", () => {
    const users = new Map<number, ZendeskUser>([
      [1, { id: 1, name: "Cara Customer", email: "cara@client.test", role: "end-user" }],
      [2, { id: 2, name: "Ali Agent", email: "ali@acme.test", role: "agent" }],
    ]);
    const { publicChunks, internalChunks } = zendeskTicketChunks(
      { id: 7, subject: "Refund", status: "open", requester_id: 1, assignee_id: 2, updated_at: "2026-11-30T10:00:00Z" },
      [
        { id: 11, author_id: 1, plain_body: "I want a refund", public: true, created_at: "2026-11-30T09:00:00Z" },
        { id: 12, author_id: 2, plain_body: "Customer is on the legacy plan, check with finance", public: false, created_at: "2026-11-30T09:30:00Z" },
        { id: 13, author_id: 2, plain_body: "Refund issued", public: true, created_at: "2026-11-30T09:45:00Z", attachments: [{ file_name: "receipt.pdf" }] },
      ],
      users
    );
    expect(publicChunks[0].content).toContain("Requester: Cara Customer <cara@client.test>");
    expect(publicChunks.map(c => c.content).join("\n")).not.toContain("legacy plan");
    expect(publicChunks[2].content).toContain("[Attachments: receipt.pdf]");
    expect(publicChunks[1].sourceUpdatedAt?.toISOString()).toBe("2026-11-30T09:00:00.000Z");
    expect(internalChunks).toHaveLength(2);
    expect(internalChunks[1].content).toContain("Ali Agent (agent) added an internal note:");
  });

  it("maps agents and article visibility to access", () => {
    const agents = agentAccess(
      [
        { id: 2, email: "Ali@Acme.test", role: "agent" },
        { id: 3, email: "boss@acme.test", role: "admin" },
        { id: 4, email: "gone@acme.test", role: "agent", active: false },
        { id: 5, email: "cara@client.test", role: "end-user" },
      ],
      null
    );
    expect(agents.mode).toBe("restricted");
    expect(agents.principals).toEqual([
      { type: "external_user", provider: "zendesk", id: "2" },
      { type: "email", id: "ali@acme.test" },
      { type: "external_user", provider: "zendesk", id: "3" },
      { type: "email", id: "boss@acme.test" },
    ]);
    const segments = new Map([
      [10, "staff"],
      [11, "signed_in_users"],
    ]);
    const a = { id: 1, updated_at: "2026-01-01T00:00:00Z" };
    expect(articleAccess(a, segments, agents)).toEqual({ mode: "source" });
    expect(articleAccess({ ...a, draft: true }, segments, agents)).toBe(agents);
    expect(articleAccess({ ...a, user_segment_id: 10 }, segments, agents)).toBe(agents);
    expect(articleAccess({ ...a, user_segment_ids: [10, 11] }, segments, agents)).toEqual({ mode: "source" });
    expect(articleAccess({ ...a, user_segment_id: 99 }, segments, agents)).toBe(agents); // unknown → safe side
  });
});

function fakeZendesk() {
  const state = {
    requests: [] as Array<{ method: string; url: string; body?: unknown }>,
    deletedTicket: true,
    articleGone: false,
  };
  const users = [
    { id: 100, name: "Owner Agent", email: "owner@acme.test", role: "admin" },
    { id: 101, name: "Ali Agent", email: "ali@acme.test", role: "agent" },
  ];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    state.requests.push({ method, url: url.toString(), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    expect(url.origin).toBe("https://acme.zendesk.com");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer zd-token");
    const p = url.pathname;
    if (p === "/api/v2/users/me.json") return json({ user: users[0] });
    if (p === "/api/v2/users.json") return json({ users, meta: { has_more: false } });
    if (p === "/api/v2/webhooks" && method === "POST") return json({ error: "Forbidden" }, 403);
    if (p === "/api/v2/incremental/tickets/cursor.json") {
      const cursor = url.searchParams.get("cursor");
      if (!cursor) {
        expect(Number(url.searchParams.get("start_time"))).toBeGreaterThan(0);
        return json({
          tickets: [
            { id: 1, subject: "Login broken", status: "open", requester_id: 200, updated_at: "2026-11-29T10:00:00Z" },
            { id: 2, subject: "Old", status: state.deletedTicket ? "deleted" : "open", updated_at: "2026-11-29T11:00:00Z" },
          ],
          users: [{ id: 200, name: "Cara", email: "cara@client.test", role: "end-user" }],
          after_cursor: "c1",
          end_of_stream: false,
        });
      }
      if (cursor === "c1") return json({ tickets: [{ id: 3, subject: "Billing", status: "solved", updated_at: "2026-11-29T12:00:00Z" }], after_cursor: "c2", end_of_stream: true });
      if (cursor === "c2") return json({ tickets: [], after_cursor: "c2", end_of_stream: true });
    }
    if (p === "/api/v2/tickets/1/comments.json")
      return json({
        comments: [
          { id: 11, author_id: 200, plain_body: "I can't log in", public: true, created_at: "2026-11-29T09:00:00Z" },
          { id: 12, author_id: 101, plain_body: "SSO misconfigured on their side", public: false, created_at: "2026-11-29T09:30:00Z" },
        ],
        users: [{ id: 200, name: "Cara", email: "cara@client.test", role: "end-user" }],
        meta: { has_more: false },
      });
    if (p === "/api/v2/tickets/3/comments.json") return json({ comments: [{ id: 31, author_id: 100, plain_body: "Invoice resent", public: true, created_at: "2026-11-29T12:00:00Z" }], meta: { has_more: false } });
    if (p === "/api/v2/help_center/incremental/articles.json")
      return json({
        articles: [
          { id: 900, title: "Reset your password", body: "<p>Go to <b>Settings</b></p>", html_url: "https://acme.zendesk.com/hc/articles/900", updated_at: "2026-11-01T00:00:00Z" },
          { id: 901, title: "Internal runbook", body: "<p>Escalate to L2</p>", draft: true, updated_at: "2026-11-02T00:00:00Z" },
        ],
        next_page: null,
        end_time: 1764000000,
      });
    if (p === "/api/v2/help_center/user_segments.json") return json({ user_segments: [], meta: { has_more: false } });
    if (p === "/api/v2/help_center/articles.json") return json({ articles: state.articleGone ? [{ id: 900 }] : [{ id: 900 }, { id: 901 }], meta: { has_more: false } });
    if (p === "/api/v2/help_center/articles/901.json") return state.articleGone ? json({ error: "RecordNotFound" }, 404) : json({ article: { id: 901 } });
    if (p === "/api/v2/tickets/1.json") return json({ ticket: { id: 1, subject: "Login broken (updated)", status: "pending", requester_id: 200, updated_at: "2026-11-30T10:00:00Z" } });
    if (p === "/api/v2/tickets/3.json") return json({ error: "RecordNotFound" }, 404);
    return json({ error: `unexpected ${method} ${p}` }, 500);
  };
  return { state, fetch: vi.fn(fetchImpl) };
}

describeDb("Zendesk sync (Postgres, mocked API)", () => {
  let prisma: typeof import("@/lib/db").prisma;
  let fx: Awaited<ReturnType<typeof import("@/lib/jobs/test-fixtures").createWorkspaceFixture>>;

  beforeAll(async () => {
    prisma = (await import("@/lib/db")).prisma;
    const { encrypt } = await import("@/lib/crypto");
    const { createWorkspaceFixture } = await import("@/lib/jobs/test-fixtures");
    fx = await createWorkspaceFixture("zendesk");
    await prisma.source.update({ where: { id: fx.source.id }, data: { accessToken: encrypt("zd-token"), config: { zendeskSubdomain: "acme" } } });
  });
  beforeEach(() => {
    embed.mockReset();
    embed.mockImplementation(fakeVectors);
  });
  afterAll(async () => {
    await prisma.externalIdentity.deleteMany({ where: { provider: "zendesk", externalId: "100", userId: fx.user.id } });
    const { deleteWorkspaceFixture } = await import("@/lib/jobs/test-fixtures");
    await deleteWorkspaceFixture(fx.workspace.id);
  });

  const docs = () =>
    prisma.document.findMany({ where: { sourceId: fx.source.id }, include: { access: true }, orderBy: { externalId: "asc" } });

  it("indexes tickets through the incremental cursor, restricts internal notes to agents and removes deleted tickets", async () => {
    const { startSyncRun, finishSyncRun, upsertDocument } = await import("@/modules/sources/pipeline");
    const { runZendeskSync, readZendeskCursor } = await import("./zendesk");
    // A ticket indexed earlier that has since been deleted in Zendesk.
    await upsertDocument({ sourceId: fx.source.id, externalId: "zendesk-ticket-2", title: "#2 Old", content: "old ticket" });
    const z = fakeZendesk();
    const run = await startSyncRun({ sourceId: fx.source.id, trigger: "connect" });
    expect(await runZendeskSync(fx.source.id, { runId: run.id, trigger: "connect" }, { fetch: z.fetch as unknown as typeof fetch })).toEqual({ status: "succeeded" });
    await finishSyncRun(run.id, { status: "succeeded" });

    const all = await docs();
    expect(all.map(d => d.externalId)).toEqual(["zendesk-article-900", "zendesk-article-901", "zendesk-ticket-1", "zendesk-ticket-1-internal", "zendesk-ticket-3"]);
    const pub = all.find(d => d.externalId === "zendesk-ticket-1")!;
    expect(pub).toMatchObject({ aclMode: "source", title: "#1 Login broken", url: "https://acme.zendesk.com/agent/tickets/1" });
    expect(pub.rawContent).toContain("I can't log in");
    expect(pub.rawContent).not.toContain("SSO misconfigured");
    const internal = all.find(d => d.externalId === "zendesk-ticket-1-internal")!;
    expect(internal.aclMode).toBe("restricted");
    expect(internal.rawContent).toContain("SSO misconfigured");
    expect(internal.access.map(a => `${a.principalType}:${a.principalId}`).sort()).toEqual(["email:ali@acme.test", "email:owner@acme.test", "external_user:100", "external_user:101"]);
    expect(all.find(d => d.externalId === "zendesk-article-901")!.aclMode).toBe("restricted"); // draft
    expect(all.find(d => d.externalId === "zendesk-article-900")!.rawContent).toContain("Go to Settings");

    const src = await prisma.source.findUnique({ where: { id: fx.source.id } });
    expect(readZendeskCursor(src!.syncCursor).tickets?.cursor).toBe("c2");
    // Not an admin-created webhook: recorded, and the scheduled sync keeps working.
    expect(src!.config).toMatchObject({ zendeskUserId: 100, webhook: { status: "unavailable" } });
    expect(await prisma.externalIdentity.findFirst({ where: { provider: "zendesk", externalId: "100" } })).toMatchObject({ userId: fx.user.id, email: "owner@acme.test" });

    // Next run: continues from the stored cursor; unchanged items are not re-fetched; a vanished draft is removed.
    z.state.requests.length = 0;
    z.state.articleGone = true;
    const run2 = await startSyncRun({ sourceId: fx.source.id, trigger: "manual" });
    await runZendeskSync(fx.source.id, { runId: run2.id, trigger: "manual" }, { fetch: z.fetch as unknown as typeof fetch });
    await finishSyncRun(run2.id, { status: "succeeded" });
    const urls = z.state.requests.map(r => r.url);
    expect(urls.some(u => u.includes("/incremental/tickets/cursor.json?cursor=c2"))).toBe(true);
    expect(urls.some(u => u.includes("/incremental/tickets/cursor.json?start_time="))).toBe(false);
    expect(urls.some(u => u.includes("/help_center/incremental/articles.json?start_time=1764000000"))).toBe(true);
    expect(urls.some(u => u.includes("/tickets/1/comments"))).toBe(false);
    expect((await docs()).map(d => d.externalId)).not.toContain("zendesk-article-901");
  });

  it("webhook hints refetch a ticket (and remove it when it is gone)", async () => {
    const { startSyncRun, finishSyncRun } = await import("@/modules/sources/pipeline");
    const { runZendeskSync } = await import("./zendesk");
    const z = fakeZendesk();
    const run = await startSyncRun({ sourceId: fx.source.id, trigger: "webhook" });
    await runZendeskSync(fx.source.id, { runId: run.id, trigger: "webhook", hint: { provider: "zendesk", ticketIds: [1, 3] } }, { fetch: z.fetch as unknown as typeof fetch });
    await finishSyncRun(run.id, { status: "succeeded" });
    const all = await docs();
    expect(all.find(d => d.externalId === "zendesk-ticket-1")!.title).toBe("#1 Login broken (updated)");
    expect(all.map(d => d.externalId)).not.toContain("zendesk-ticket-3");
    // Webhook runs never try to create webhooks.
    expect(z.state.requests.some(r => r.url.endsWith("/api/v2/webhooks"))).toBe(false);
  });

  it("POST /api/webhooks/zendesk verifies the per-source signing secret and queues a hinted sync", async () => {
    const { encrypt } = await import("@/lib/crypto");
    const { POST } = await import("@/app/api/webhooks/zendesk/route");
    const secret = "zd-signing-secret";
    const src = await prisma.source.findUnique({ where: { id: fx.source.id }, select: { config: true } });
    await prisma.source.update({ where: { id: fx.source.id }, data: { config: { ...(src!.config as object), webhook: { status: "active", secrets: [encrypt(secret)] } } } });
    const send = (body: unknown, opts: { secret?: string; source?: string; ts?: string } = {}) => {
      const raw = JSON.stringify(body);
      const ts = opts.ts ?? new Date().toISOString();
      return POST(
        new NextRequest(`http://test/api/webhooks/zendesk?source=${opts.source ?? fx.source.id}`, {
          method: "POST",
          body: raw,
          headers: { "x-zendesk-webhook-signature": signZendeskPayload(raw, ts, opts.secret ?? secret), "x-zendesk-webhook-signature-timestamp": ts },
        })
      );
    };
    expect((await send({ ticket_id: "5" }, { secret: "wrong" })).status).toBe(401);
    expect((await send({ ticket_id: "5" }, { source: randomUUID() })).status).toBe(401);
    expect((await send({ ticket_id: "5" }, { source: "not-a-uuid" })).status).toBe(401);
    expect((await send({ ticket_id: "5" }, { ts: new Date(Date.now() - 3600_000).toISOString() })).status).toBe(401);
    expect(await prisma.job.count({ where: { workspaceId: fx.workspace.id, type: "source.sync" } })).toBe(0);

    expect((await send({ ticket_id: "5" })).status).toBe(200);
    expect((await send({ ticket_id: "6" })).status).toBe(200);
    const jobs = await prisma.job.findMany({ where: { workspaceId: fx.workspace.id, type: "source.sync" } });
    expect(jobs).toHaveLength(1);
    expect((jobs[0].payload as { hint: unknown }).hint).toEqual({ provider: "zendesk", ticketIds: [5, 6], articleIds: [] });
    await prisma.job.deleteMany({ where: { workspaceId: fx.workspace.id } });
  });
});
