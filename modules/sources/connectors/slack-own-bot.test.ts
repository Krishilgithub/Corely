/** The Slack connector never indexes Noviant's own posts (bot answers, workflow posts) back as sources. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const embed = vi.fn();
vi.mock("@/lib/embeddings", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/embeddings")>();
  return { ...actual, generateEmbeddings: (...args: unknown[]) => embed(...args) };
});

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { startSyncRun, finishSyncRun } from "@/modules/sources/pipeline";
import { SlackClient, type SlackChannel, type SlackMessage } from "./slack-api";
import { cmpTs } from "./slack-format";
import { isOwnBotMessage, runSlackSync } from "./slack";
import { SyncBudget } from "./slack-notion-state";

describe("isOwnBotMessage", () => {
  const own = { botId: "BBOT", botUserId: "UBOT", appId: "A123" };
  it("matches the installed bot's id, its bot user and the app id", () => {
    expect(isOwnBotMessage({ ts: "1", bot_id: "BBOT", subtype: "bot_message", text: "x" }, own)).toBe(true);
    expect(isOwnBotMessage({ ts: "1", user: "UBOT", text: "x" }, own)).toBe(true);
    expect(isOwnBotMessage({ ts: "1", bot_id: "BOTHER", app_id: "A123", text: "x" }, own)).toBe(true);
    expect(isOwnBotMessage({ ts: "1", bot_id: "BOTHER", bot_profile: { app_id: "A123" }, text: "x" }, own)).toBe(true);
  });
  it("keeps people and other apps' bots", () => {
    expect(isOwnBotMessage({ ts: "1", user: "U1", text: "x" }, own)).toBe(false);
    expect(isOwnBotMessage({ ts: "1", bot_id: "BOTHER", subtype: "bot_message", text: "x" }, own)).toBe(false);
    expect(isOwnBotMessage({ ts: "1", bot_id: "BBOT", text: "x" }, {})).toBe(false);
  });
});

const ts = (iso: string) => `${Math.floor(Date.parse(iso) / 1000)}.000100`;

describeDb("Slack connector skips Noviant's own messages (Postgres, Slack API mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const day = "2026-11-20";
  const history = new Map<string, SlackMessage[]>();
  const replies = new Map<string, SlackMessage[]>();
  const channels: SlackChannel[] = [{ id: "C1", name: "eng", is_channel: true, is_member: true }];
  const users: Record<string, { id: string; is_bot?: boolean; real_name?: string }> = {
    U1: { id: "U1", real_name: "Alice" },
    U2: { id: "U2", real_name: "Bob" },
    UBOT: { id: "UBOT", is_bot: true, real_name: "Noviant" },
  };

  const handle = async (input: string | URL): Promise<Response> => {
    const url = new URL(String(input));
    const method = url.pathname.replace("/api/", "");
    const p = Object.fromEntries(url.searchParams.entries());
    const json = (body: Record<string, unknown>) => new Response(JSON.stringify({ ok: true, ...body }), { status: 200 });
    switch (method) {
      case "auth.test":
        return json({ url: "https://acme.slack.com/", team_id: "T1", user_id: "UBOT", bot_id: "BBOT" });
      case "conversations.list":
        return json({ channels, response_metadata: { next_cursor: "" } });
      case "conversations.history": {
        const msgs = (history.get(p.channel) ?? [])
          .filter(m => !p.oldest || cmpTs(m.ts, p.oldest) >= 0)
          .filter(m => !p.latest || cmpTs(m.ts, p.latest) < 0)
          .sort((a, b) => cmpTs(b.ts, a.ts));
        return json({ messages: msgs, response_metadata: { next_cursor: "" } });
      }
      case "conversations.replies": {
        const msgs = replies.get(`${p.channel}:${p.ts}`);
        if (!msgs) return new Response(JSON.stringify({ ok: false, error: "thread_not_found" }), { status: 200 });
        return json({ messages: msgs, response_metadata: { next_cursor: "" } });
      }
      case "users.info": {
        const user = users[p.user];
        return user ? json({ user }) : new Response(JSON.stringify({ ok: false, error: "user_not_found" }), { status: 200 });
      }
      default:
        return new Response(JSON.stringify({ ok: false, error: "unknown_method" }), { status: 200 });
    }
  };

  beforeAll(async () => {
    fx = await createWorkspaceFixture("slack");
    await prisma.source.update({
      where: { id: fx.source.id },
      data: { accessToken: "encrypted-placeholder", config: { teamId: "T1", scope: "channels:read,channels:history,users:read,files:read" } },
    });
    const at = (hh: string) => ts(`${day}T${hh}:00Z`);

    // A thread: a person asks, Noviant answers, a person adds the real answer.
    const askRoot: SlackMessage = { ts: at("09:00"), thread_ts: at("09:00"), reply_count: 2, reply_users: ["UBOT", "U2"], latest_reply: at("09:10"), user: "U1", text: "How do we rotate the API keys?" };
    // A thread whose only reply is Noviant's: the root is knowledge, the bot answer is not.
    const planRoot: SlackMessage = { ts: at("10:00"), thread_ts: at("10:00"), reply_count: 1, reply_users: ["UBOT"], latest_reply: at("10:01"), user: "U1", text: "Launch plan: beta on Monday, GA in two weeks" };
    // A workflow post by Noviant that people replied to.
    const digestRoot: SlackMessage = { ts: at("11:00"), thread_ts: at("11:00"), reply_count: 1, reply_users: ["U2"], latest_reply: at("11:05"), user: "UBOT", bot_id: "BBOT", text: "CORELY-DIGEST weekly summary" };

    history.set("C1", [
      askRoot,
      planRoot,
      digestRoot,
      { ts: at("12:00"), user: "U2", text: "Deploys freeze on Fridays" },
      { ts: at("12:05"), user: "UBOT", bot_id: "BBOT", text: "CORELY-ANSWER the freeze starts at noon [1]" },
      { ts: at("12:10"), subtype: "bot_message", bot_id: "BBOT", text: "CORELY-WORKFLOW-POST reminder" },
      { ts: at("12:15"), subtype: "bot_message", bot_id: "BGITHUB", username: "GitHub", text: "PR #42 merged into main" },
    ]);
    replies.set(`C1:${askRoot.ts}`, [
      askRoot,
      { ts: at("09:05"), thread_ts: askRoot.ts, user: "UBOT", bot_id: "BBOT", text: "CORELY-ANSWER use the rotation script [1]" },
      { ts: at("09:10"), thread_ts: askRoot.ts, user: "U2", text: "Run make rotate-keys, then redeploy" },
    ]);
    replies.set(`C1:${planRoot.ts}`, [planRoot, { ts: at("10:01"), thread_ts: planRoot.ts, user: "UBOT", bot_id: "BBOT", text: "CORELY-ANSWER noted" }]);
    replies.set(`C1:${digestRoot.ts}`, [digestRoot, { ts: at("11:05"), thread_ts: digestRoot.ts, user: "U2", text: "Thanks, the outage is fixed now" }]);

    embed.mockImplementation(async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, (_, j) => (j === 0 ? 1 : 0.001))));
    vi.stubGlobal("fetch", vi.fn(handle));
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await deleteWorkspaceFixture(fx.workspace.id);
  });

  it("indexes people and other bots, never Noviant's answers or posts", async () => {
    const run = await startSyncRun({ sourceId: fx.source.id, trigger: "manual" });
    const client = new SlackClient({ token: "xoxb-test", sleep: async () => {} });
    await runSlackSync(fx.source.id, { runId: run.id, trigger: "manual" }, { client, token: "xoxb-test", budget: new SyncBudget(10 * 60_000) });
    await finishSyncRun(run.id, { status: "succeeded" });

    const docs = await prisma.document.findMany({
      where: { sourceId: fx.source.id },
      include: { chunks: { select: { content: true } } },
      orderBy: { externalId: "asc" },
    });
    const text = docs.flatMap(d => d.chunks.map(c => c.content)).join("\n");
    expect(text).not.toContain("CORELY-");
    expect(text).toContain("Deploys freeze on Fridays");
    expect(text).toContain("PR #42 merged into main");
    expect(text).toContain("Run make rotate-keys");
    expect(text).toContain("Thanks, the outage is fixed now");
    // The root of a bot-only thread stays searchable as a plain message of its day.
    const dayDoc = docs.find(d => d.externalId.includes(":day:"));
    expect(dayDoc?.chunks.map(c => c.content).join("\n")).toContain("Launch plan: beta on Monday");

    const threadIds = docs.filter(d => d.externalId.includes(":thread:")).map(d => d.externalId);
    expect(threadIds).toHaveLength(2); // the key-rotation thread and the replies to the digest
    expect(threadIds.some(id => id.endsWith(history.get("C1")![1].ts))).toBe(false);

    const cursor = (await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } })).syncCursor as { botId?: string };
    expect(cursor.botId).toBe("BBOT");
  });
});
