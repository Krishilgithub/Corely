import { describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { clearSlackEventHandlers, dispatchSlackEvent, onSlackEvent, slackEventToPending, verifySlackSignature } from "./slack-events";

vi.mock("@/lib/db", () => ({ prisma: { source: { findMany: vi.fn(async () => []) } } }));

const secret = "8f742231b10e8888abcd99yyyzzz85a5"; // gitleaks:allow (fake test value)
const sign = (body: string, ts: number, key = secret) => `v0=${createHmac("sha256", key).update(`v0:${ts}:${body}`).digest("hex")}`;

describe("verifySlackSignature", () => {
  const body = JSON.stringify({ type: "event_callback", event: { type: "message" } });
  const now = 1_764_000_000;

  it("accepts a correct v0 signature inside the 5-minute window", () => {
    expect(verifySlackSignature({ rawBody: body, timestamp: String(now), signature: sign(body, now), signingSecret: secret, nowSeconds: now + 100 })).toBe(true);
  });

  it("rejects wrong secrets, tampered bodies, stale or future timestamps and missing headers", () => {
    const base = { rawBody: body, timestamp: String(now), signingSecret: secret, nowSeconds: now };
    expect(verifySlackSignature({ ...base, signature: sign(body, now, "other") })).toBe(false);
    expect(verifySlackSignature({ ...base, rawBody: `${body} `, signature: sign(body, now) })).toBe(false);
    expect(verifySlackSignature({ ...base, signature: sign(body, now), nowSeconds: now + 301 })).toBe(false);
    expect(verifySlackSignature({ ...base, signature: sign(body, now), nowSeconds: now - 301 })).toBe(false);
    expect(verifySlackSignature({ ...base, signature: null })).toBe(false);
    expect(verifySlackSignature({ ...base, timestamp: null, signature: sign(body, now) })).toBe(false);
    expect(verifySlackSignature({ ...base, timestamp: "12abc", signature: sign(body, now) })).toBe(false);
    expect(verifySlackSignature({ ...base, signingSecret: "", signature: sign(body, now, "") })).toBe(false);
  });
});

describe("slackEventToPending", () => {
  const ts = "1764400000.000100"; // 2025-11-29
  it("maps new top-level messages to their day and replies to their thread", () => {
    expect(slackEventToPending({ type: "message", channel: "C1", ts })).toEqual([{ k: "day", c: "C1", v: "2025-11-29" }]);
    expect(slackEventToPending({ type: "message", channel: "C1", ts: "1764400100.000100", thread_ts: ts })).toEqual([{ k: "thread", c: "C1", ts }]);
    expect(slackEventToPending({ type: "message", subtype: "thread_broadcast", channel: "C1", ts: "1764400100.000100", thread_ts: ts })).toEqual([
      { k: "thread", c: "C1", ts },
    ]);
  });

  it("maps edits and deletions to the message that changed", () => {
    expect(slackEventToPending({ type: "message", subtype: "message_changed", channel: "C1", message: { ts } })).toEqual([{ k: "day", c: "C1", v: "2025-11-29" }]);
    expect(slackEventToPending({ type: "message", subtype: "message_deleted", channel: "C1", deleted_ts: ts, previous_message: { ts, thread_ts: "1764300000.000001" } })).toEqual([
      { k: "thread", c: "C1", ts: "1764300000.000001" },
    ]);
  });

  it("maps channel, membership and file events", () => {
    expect(slackEventToPending({ type: "channel_deleted", channel: "C1" })).toEqual([{ k: "channel_deleted", c: "C1" }]);
    expect(slackEventToPending({ type: "group_left", channel: "G1" })).toEqual([{ k: "channel_deleted", c: "G1" }]);
    expect(slackEventToPending({ type: "member_joined_channel", channel: "G1", user: "U9" })).toEqual([{ k: "member_joined", c: "G1", u: "U9" }]);
    expect(slackEventToPending({ type: "member_left_channel", channel: "G1", user: "U9" })).toEqual([{ k: "acl", c: "G1" }]);
    expect(slackEventToPending({ type: "file_deleted", file_id: "F1" })).toEqual([{ k: "file_deleted", id: "F1" }]);
  });

  it("ignores join/leave messages, app home and unknown events", () => {
    expect(slackEventToPending({ type: "message", subtype: "channel_join", channel: "C1", ts })).toEqual([]);
    expect(slackEventToPending({ type: "message", channel: "D1", channel_type: "app_home", ts })).toEqual([]);
    expect(slackEventToPending({ type: "app_mention", channel: "C1", ts })).toEqual([]);
  });
});

describe("dispatchSlackEvent", () => {
  it("runs handlers for the event type and '*', isolating failures", async () => {
    clearSlackEventHandlers();
    const seen: string[] = [];
    onSlackEvent("app_mention", "test.mention", ({ event }) => {
      seen.push(`mention:${event.type}`);
    });
    onSlackEvent("app_mention", "test.broken", () => {
      throw new Error("boom");
    });
    const result = await dispatchSlackEvent({ type: "event_callback", team_id: "T1", event: { type: "app_mention", channel: "C1", ts: "1.1" } });
    expect(seen).toEqual(["mention:app_mention"]);
    // mention + broken + built-in indexing handler ("*") + the Slack bot's app_mention handler (lib/bots)
    expect(result).toEqual({ sources: 0, handlers: 4, failed: 1 });
    clearSlackEventHandlers();
  });
});
