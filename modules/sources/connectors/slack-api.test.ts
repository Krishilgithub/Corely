import { afterEach, describe, expect, it, vi } from "vitest";
import { SlackClient, SlackApiError, SlackAuthError } from "./slack-api";

function json(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SlackClient", () => {
  it("follows next_cursor through every page and sends the bot token", async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const cursor = new URL(String(url)).searchParams.get("cursor");
      if (!cursor) return json({ ok: true, channels: [{ id: "C1" }], response_metadata: { next_cursor: "p2" } });
      if (cursor === "p2") return json({ ok: true, channels: [{ id: "C2" }], response_metadata: { next_cursor: "p3" } });
      return json({ ok: true, channels: [{ id: "C3" }], response_metadata: { next_cursor: "" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new SlackClient({ token: "xoxb-test", sleep: async () => {} });
    const all = await client.all<{ id: string }>("conversations.list", { types: "public_channel" }, "channels");
    expect(all.map(c => c.id)).toEqual(["C1", "C2", "C3"]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("https://slack.com/api/conversations.list?");
    expect(url).toContain("limit=200");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer xoxb-test");
  });

  it("waits for Retry-After on HTTP 429 and then succeeds", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      calls++;
      if (calls === 1) return new Response("", { status: 429, headers: { "retry-after": "7" } });
      return json({ ok: true, messages: [{ ts: "1.0" }] });
    }));
    const sleeps: number[] = [];
    const client = new SlackClient({ token: "x", sleep: async ms => { sleeps.push(ms); } });
    const res = await client.call<{ messages: unknown[] }>("conversations.history", { channel: "C1" });
    expect(res.messages).toHaveLength(1);
    expect(sleeps).toContain(7000);
    expect(calls).toBe(2);
  });

  it("gives up with a retryable 429 error when Slack keeps rate limiting", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 429, headers: { "retry-after": "1" } })));
    const client = new SlackClient({ token: "x", sleep: async () => {}, retry: { retries: 2 } });
    await expect(client.call("conversations.history", { channel: "C1" })).rejects.toMatchObject({ status: 429 });
  });

  it("maps ok:false answers to SlackApiError / SlackAuthError", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL) =>
      String(url).includes("auth.test") ? json({ ok: false, error: "token_revoked" }) : json({ ok: false, error: "missing_scope", needed: "groups:history" })
    ));
    const client = new SlackClient({ token: "x", sleep: async () => {} });
    await expect(client.call("auth.test")).rejects.toBeInstanceOf(SlackAuthError);
    const err = await client.call("conversations.history").catch(e => e);
    expect(err).toBeInstanceOf(SlackApiError);
    expect(err.code).toBe("missing_scope");
    expect(err.message).toContain("groups:history");
  });

  it("throttles a method to its tier limit per minute", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ ok: true })));
    let now = 0;
    const sleeps: number[] = [];
    const client = new SlackClient({
      token: "x",
      now: () => now,
      sleep: async ms => {
        sleeps.push(ms);
        now += ms;
      },
      perMinute: { "conversations.list": 2 },
    });
    await client.call("conversations.list");
    now += 1000;
    await client.call("conversations.list");
    now += 1000;
    await client.call("conversations.list"); // third call within the minute waits for the first to age out
    expect(sleeps).toEqual([58_000]);
    expect(client.limitFor("conversations.history")).toBe(50); // Tier 3
    expect(client.limitFor("users.info")).toBe(100); // Tier 4
  });
});
