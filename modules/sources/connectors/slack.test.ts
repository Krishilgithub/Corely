import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { startSyncRun, finishSyncRun, type SyncTrigger } from "@/modules/sources/pipeline";
import { SlackClient, type SlackChannel, type SlackMessage } from "./slack-api";
import { cmpTs } from "./slack-format";
import { runSlackSync, type SlackCursor } from "./slack";
import { appendPending, SyncBudget } from "./slack-notion-state";

const fakeVectors = async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, (_, j) => (j === 0 ? 1 : 0.001)));
const ts = (iso: string) => `${Math.floor(Date.parse(iso) / 1000)}.000100`;

/** A tiny in-memory Slack workspace served through a stubbed fetch. */
class FakeSlack {
  channels: SlackChannel[] = [];
  history = new Map<string, SlackMessage[]>();
  replies = new Map<string, SlackMessage[]>();
  members = new Map<string, string[]>();
  files = new Map<string, string>();
  users: Record<string, { id: string; is_bot?: boolean; real_name?: string; profile?: { email?: string; display_name?: string } }> = {};
  calls: string[] = [];
  rateLimitNextHistory = false;

  handle = async (input: string | URL): Promise<Response> => {
    const url = new URL(String(input));
    if (url.hostname === "files.slack.com") {
      const body = this.files.get(url.pathname);
      return body ? new Response(body, { status: 200, headers: { "content-type": "text/plain" } }) : new Response("", { status: 404 });
    }
    const method = url.pathname.replace("/api/", "");
    this.calls.push(method);
    const p = Object.fromEntries(url.searchParams.entries());
    const json = (body: Record<string, unknown>) => new Response(JSON.stringify({ ok: true, ...body }), { status: 200 });
    const page = <T>(items: T[], key: string) => {
      const start = Number(p.cursor ?? 0);
      const next = start + 2 < items.length ? String(start + 2) : "";
      return json({ [key]: items.slice(start, start + 2), response_metadata: { next_cursor: next } });
    };
    switch (method) {
      case "auth.test":
        return json({ url: "https://acme.slack.com/", team_id: "T1", user_id: "UBOT" });
      case "conversations.list":
        return page(this.channels, "channels");
      case "conversations.history": {
        if (this.rateLimitNextHistory) {
          this.rateLimitNextHistory = false;
          return new Response("", { status: 429, headers: { "retry-after": "1" } });
        }
        const inclusive = p.inclusive === "true";
        const msgs = (this.history.get(p.channel) ?? [])
          .filter(m => !p.oldest || (inclusive ? cmpTs(m.ts, p.oldest) >= 0 : cmpTs(m.ts, p.oldest) > 0))
          .filter(m => !p.latest || (inclusive ? cmpTs(m.ts, p.latest) <= 0 : cmpTs(m.ts, p.latest) < 0))
          .sort((a, b) => cmpTs(b.ts, a.ts));
        return page(msgs, "messages");
      }
      case "conversations.replies": {
        const msgs = this.replies.get(`${p.channel}:${p.ts}`);
        if (!msgs) return new Response(JSON.stringify({ ok: false, error: "thread_not_found" }), { status: 200 });
        return page(msgs, "messages");
      }
      case "conversations.members":
        return page(this.members.get(p.channel) ?? [], "members");
      case "users.info": {
        const user = this.users[p.user];
        return user ? json({ user }) : new Response(JSON.stringify({ ok: false, error: "user_not_found" }), { status: 200 });
      }
      default:
        return new Response(JSON.stringify({ ok: false, error: "unknown_method" }), { status: 200 });
    }
  };
}

describeDb("Slack connector (Postgres, Slack API and embeddings mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let aliceId: string;
  const slack = new FakeSlack();
  const day1 = "2026-11-20";
  const day2 = "2026-11-21";
  const rootTs = ts(`${day1}T10:00:00Z`);
  const replyTs = ts(`${day1}T10:05:00Z`);
  const plain1 = ts(`${day1}T11:00:00Z`);
  const plain2 = ts(`${day2}T09:00:00Z`);
  const privateTs = ts(`${day2}T12:00:00Z`);

  beforeAll(async () => {
    fx = await createWorkspaceFixture("slack");
    await prisma.source.update({ where: { id: fx.source.id }, data: { accessToken: "encrypted-placeholder", config: { teamId: "T1", scope: "channels:read,channels:history,groups:read,groups:history,users:read,users:read.email,files:read" } } });
    const alice = await prisma.user.create({ data: { workspaceId: fx.workspace.id, email: `alice-${fx.tag}@corp.test`, name: "Alice" } });
    aliceId = alice.id;

    slack.channels = [
      { id: "C1", name: "eng", is_channel: true, is_member: true },
      { id: "G1", name: "leads", is_group: true, is_private: true, is_member: true },
      { id: "C2", name: "random", is_channel: true, is_member: false },
    ];
    slack.users = {
      U1: { id: "U1", real_name: "Alice", profile: { display_name: "alice", email: `alice-${fx.tag}@corp.test` } },
      U2: { id: "U2", real_name: "Bob", profile: { display_name: "bob" } },
      UBOT: { id: "UBOT", is_bot: true, real_name: "Noviant" },
    };
    const root: SlackMessage = { ts: rootTs, thread_ts: rootTs, reply_count: 1, latest_reply: replyTs, user: "U1", text: "Ship v2 Friday?" };
    slack.history.set("C1", [
      root,
      { ts: plain1, user: "U2", text: "lunch at noon" },
      { ts: plain2, user: "U1", text: "runbook attached", files: [{ id: "F1", name: "runbook.md", mimetype: "text/markdown", size: 40, mode: "hosted", url_private_download: "https://files.slack.com/files-pri/T1-F1/download/runbook.md", permalink: "https://acme.slack.com/files/U1/F1/runbook.md" }] },
    ]);
    slack.replies.set(`C1:${rootTs}`, [root, { ts: replyTs, thread_ts: rootTs, user: "U2", text: "Yes <@U1>, QA passed" }]);
    slack.history.set("G1", [{ ts: privateTs, user: "U2", text: "comp plan draft" }]);
    slack.members.set("G1", ["U1", "U2", "UBOT"]);
    slack.files.set("/files-pri/T1-F1/download/runbook.md", "# Runbook\nRestart the API with make restart.");
    vi.stubGlobal("fetch", vi.fn(slack.handle));
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.externalIdentity.deleteMany({ where: { userId: aliceId } });
    await deleteWorkspaceFixture(fx.workspace.id);
  });
  beforeEach(() => {
    embed.mockReset();
    embed.mockImplementation(fakeVectors);
  });

  async function run(trigger: SyncTrigger) {
    const syncRun = await startSyncRun({ sourceId: fx.source.id, trigger });
    const client = new SlackClient({ token: "xoxb-test", sleep: async () => {} });
    const result = await runSlackSync(fx.source.id, { runId: syncRun.id, trigger }, { client, token: "xoxb-test", budget: new SyncBudget(10 * 60_000) });
    await finishSyncRun(syncRun.id, { status: "succeeded" });
    return result;
  }
  const docs = () => prisma.document.findMany({ where: { sourceId: fx.source.id }, include: { access: true }, orderBy: { externalId: "asc" } });

  it("first sync: thread, channel-day and file documents with per-message chunk times and channel ACLs", async () => {
    slack.rateLimitNextHistory = true; // a 429 on the first history call is retried
    expect(await run("connect")).toBeUndefined();

    const all = await docs();
    expect(all.map(d => d.externalId)).toEqual([
      `slack:C1:day:${day1}`,
      `slack:C1:day:${day2}`,
      "slack:C1:file:F1",
      `slack:C1:thread:${rootTs}`,
      `slack:G1:day:${day2}`,
    ]);

    const thread = all.find(d => d.externalId.includes("thread"))!;
    expect(thread.aclMode).toBe("source");
    expect(thread.sourceUpdatedAt?.toISOString()).toBe(`${day1}T10:05:00.000Z`);
    const chunks = await prisma.$queryRaw<Array<{ content: string; at: Date }>>`
      SELECT content, source_updated_at AS at FROM document_chunks WHERE document_id = ${thread.id}::uuid ORDER BY chunk_index`;
    expect(chunks.map(c => c.at.toISOString())).toEqual([`${day1}T10:00:00.000Z`, `${day1}T10:05:00.000Z`]);
    expect(chunks[1].content).toContain("Yes @alice, QA passed");

    const file = all.find(d => d.externalId === "slack:C1:file:F1")!;
    expect(file.rawContent).toContain("make restart");

    const priv = all.find(d => d.externalId.startsWith("slack:G1"))!;
    expect(priv.aclMode).toBe("restricted");
    expect(priv.access.map(a => `${a.principalType}:${a.principalId}:${a.provider}`).sort()).toEqual([
      `email:alice-${fx.tag}@corp.test:`,
      "external_user:U1:slack",
      "external_user:U2:slack",
    ]);

    // Alice's Slack account is linked to her Noviant user by email.
    const identity = await prisma.externalIdentity.findUnique({ where: { provider_externalId: { provider: "slack", externalId: "U1" } } });
    expect(identity?.userId).toBe(aliceId);

    const cursor = (await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor as SlackCursor;
    expect(cursor.channels?.C1?.latestTs).toBe(plain2);
    expect(cursor.channels?.C1?.fullAt).toBeTruthy();
    expect(cursor.lastFullAt).toBeTruthy();
    expect(slack.calls).not.toContain("conversations.join");
  });

  it("incremental sync rebuilds only days with new messages", async () => {
    const newTs = ts(`${day2}T15:00:00Z`);
    slack.history.get("C1")!.push({ ts: newTs, user: "U2", text: "deploy done" });
    embed.mockClear();
    await run("schedule");
    const day2Doc = await prisma.document.findUniqueOrThrow({ where: { sourceId_externalId: { sourceId: fx.source.id, externalId: `slack:C1:day:${day2}` } } });
    expect(day2Doc.rawContent).toContain("deploy done");
    expect(day2Doc.sourceUpdatedAt?.toISOString()).toBe(`${day2}T15:00:00.000Z`);
    // Only the changed day was re-embedded.
    expect(embed).toHaveBeenCalledTimes(1);
    const cursor = (await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor as SlackCursor;
    expect(cursor.channels?.C1?.latestTs).toBe(newTs);
  });

  it("event work: a deleted message's day is rebuilt and emptied days are removed", async () => {
    slack.history.set("C1", slack.history.get("C1")!.filter(m => m.ts !== plain1));
    await appendPending([fx.source.id], [{ k: "day", c: "C1", v: day1 }]);
    await run("webhook");
    const ids = (await docs()).map(d => d.externalId);
    expect(ids).not.toContain(`slack:C1:day:${day1}`);
    expect(ids).toContain(`slack:C1:thread:${rootTs}`);
  });

  it("removing the bot from a channel drops that channel's documents", async () => {
    slack.channels = slack.channels.map(c => (c.id === "G1" ? { ...c, is_member: false } : c));
    await run("schedule");
    expect((await docs()).some(d => d.externalId.startsWith("slack:G1"))).toBe(false);
  });

  it("a full resync sweeps threads and files deleted in Slack", async () => {
    // Thread deleted: root and replies gone; file message removed.
    slack.history.set("C1", slack.history.get("C1")!.filter(m => m.ts !== rootTs && m.ts !== plain2));
    slack.replies.delete(`C1:${rootTs}`);
    await prisma.source.update({
      where: { id: fx.source.id },
      data: { syncCursor: { ...((await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor as object), lastFullAt: "2020-01-01T00:00:00.000Z" } },
    });
    await run("schedule");
    const ids = (await docs()).map(d => d.externalId);
    expect(ids).toEqual([`slack:C1:day:${day2}`]);
  });
});
