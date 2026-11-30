import { describe, expect, it } from "vitest";
import type { SlackChannel, SlackMessage } from "./slack-api";
import {
  buildDayDocument,
  buildThreadDocument,
  channelLabel,
  cmpTs,
  dayEndTs,
  dayOf,
  dayStartTs,
  groupHistory,
  lookbackTs,
  maxTs,
  parseSlackExternalId,
  renderSlackText,
  slackPermalink,
  tsToDate,
  type SlackDocContext,
} from "./slack-format";

const names = { user: (id: string) => ({ U1: "Alice", U2: "Bob" } as Record<string, string>)[id], channel: () => undefined };
const channel: SlackChannel = { id: "C1", name: "eng", is_channel: true, is_member: true };
const ctx: SlackDocContext = { channel, label: "#eng", teamId: "T1", teamUrl: "https://acme.slack.com/", names };

const ts = (iso: string, micro = "000100") => `${Math.floor(Date.parse(iso) / 1000)}.${micro}`;

describe("slack timestamps", () => {
  it("compares ts strings exactly (no float rounding)", () => {
    expect(cmpTs("1700000000.000100", "1700000000.000099")).toBe(1);
    expect(cmpTs("1700000000.000100", "1700000000.0001")).toBe(0);
    expect(cmpTs("1699999999.999999", "1700000000.000000")).toBe(-1);
    expect(maxTs("1700000000.000001", undefined, "1700000000.000010")).toBe("1700000000.000010");
  });

  it("maps ts to UTC days and day bounds", () => {
    const t = ts("2026-11-29T23:59:30Z");
    expect(dayOf(t)).toBe("2026-11-29");
    expect(tsToDate(t).toISOString()).toBe("2026-11-29T23:59:30.000Z");
    expect(dayStartTs("2026-11-29")).toBe(`${Date.parse("2026-11-29T00:00:00Z") / 1000}.000000`);
    expect(dayEndTs("2026-11-29")).toBe(`${Date.parse("2026-11-29T23:59:59Z") / 1000}.999999`);
    expect(lookbackTs(ts("2026-11-29T15:00:00Z"), 7)).toBe(dayStartTs("2026-11-22"));
  });
});

describe("slack text and ids", () => {
  it("renders mentions, channel refs, links and entities", () => {
    const text = "Hi <@U1> see <#C9|random> and <https://x.dev/a|the doc> &amp; <https://y.dev> <!here> &lt;ok&gt;";
    expect(renderSlackText(text, names)).toBe("Hi @Alice see #random and the doc (https://x.dev/a) & https://y.dev @here <ok>");
  });

  it("parses document ids and builds permalinks", () => {
    expect(parseSlackExternalId("slack:C1:thread:1700000000.000100")).toEqual({ channelId: "C1", kind: "thread", key: "1700000000.000100" });
    expect(parseSlackExternalId("slack:C1:day:2026-11-29")?.kind).toBe("day");
    expect(parseSlackExternalId("slack-channel-C1")).toBeNull();
    expect(slackPermalink("https://acme.slack.com/", "C1", "1700000000.000100")).toBe("https://acme.slack.com/archives/C1/p1700000000000100");
    expect(slackPermalink("https://acme.slack.com", "C1", "1700000001.000100", "1700000000.000100")).toBe(
      "https://acme.slack.com/archives/C1/p1700000001000100?thread_ts=1700000000.000100&cid=C1"
    );
  });

  it("labels DMs and group DMs", () => {
    expect(channelLabel({ id: "D1", is_im: true, user: "U2" }, names)).toBe("DM with Bob");
    expect(channelLabel({ id: "G1", is_mpim: true, name: "mpdm-alice--bob-1" }, names)).toBe("Group DM: alice, bob");
  });
});

describe("slack documents", () => {
  const root: SlackMessage = { ts: ts("2026-11-20T10:00:00Z"), thread_ts: ts("2026-11-20T10:00:00Z"), reply_count: 2, user: "U1", text: "Should we ship v2 on Friday?" };
  const r1: SlackMessage = { ts: ts("2026-11-20T10:05:00Z"), thread_ts: root.ts, user: "U2", text: "Yes, <@U1> QA passed" };
  const r2: SlackMessage = { ts: ts("2026-11-21T09:00:00Z"), thread_ts: root.ts, user: "U1", text: "Shipped", files: [{ id: "F1", name: "notes.pdf" }] };
  const plainA: SlackMessage = { ts: ts("2026-11-20T11:00:00Z"), user: "U2", text: "lunch?" };
  const plainB: SlackMessage = { ts: ts("2026-11-21T08:00:00Z"), user: "U1", text: "standup notes" };
  const join: SlackMessage = { ts: ts("2026-11-21T08:30:00Z"), user: "U2", subtype: "channel_join", text: "<@U2> has joined" };
  const broadcast: SlackMessage = { ts: ts("2026-11-21T09:30:00Z"), thread_ts: root.ts, subtype: "thread_broadcast", user: "U2", text: "also here" };

  it("groups history into thread roots and per-day buckets (replies and system messages excluded)", () => {
    const { threadRoots, days } = groupHistory([plainB, broadcast, join, plainA, root]);
    expect(threadRoots.map(m => m.ts)).toEqual([root.ts]);
    expect([...days.keys()].sort()).toEqual(["2026-11-20", "2026-11-21"]);
    expect(days.get("2026-11-21")!.map(m => m.ts)).toEqual([plainB.ts]);
    expect(days.get("2026-11-20")!.map(m => m.ts)).toEqual([plainA.ts]);
  });

  it("builds one thread document with one chunk per message, each carrying its own time (AI-13)", () => {
    const doc = buildThreadDocument([r2, root, r1], ctx)!;
    expect(doc.externalId).toBe(`slack:C1:thread:${root.ts}`);
    expect(doc.title).toBe('#eng: "Should we ship v2 on Friday?"');
    expect(doc.url).toBe(`https://acme.slack.com/archives/C1/p${root.ts.replace(".", "")}`);
    expect(doc.chunks).toHaveLength(3);
    expect(doc.chunks.map(c => c.sourceUpdatedAt?.toISOString())).toEqual([
      "2026-11-20T10:00:00.000Z",
      "2026-11-20T10:05:00.000Z",
      "2026-11-21T09:00:00.000Z",
    ]);
    expect(doc.chunks[1].content).toContain("reply · Bob · 2026-11-20 10:05 UTC\nYes, @Alice QA passed");
    expect(doc.chunks[2].content).toContain("[file: notes.pdf]");
    expect(doc.chunks[1].metadata).toMatchObject({ messageTs: r1.ts, author: "Bob", authorId: "U2" });
    expect(doc.sourceUpdatedAt.toISOString()).toBe("2026-11-21T09:00:00.000Z");
    expect(doc.metadata).toMatchObject({ kind: "thread", channelId: "C1", threadTs: root.ts, messageCount: 3, scopes: [{ type: "channel", id: "C1" }] });
  });

  it("builds a channel-day document from non-thread messages only", () => {
    const doc = buildDayDocument("2026-11-20", [root, plainA, r1], ctx)!;
    expect(doc.externalId).toBe("slack:C1:day:2026-11-20");
    expect(doc.chunks).toHaveLength(1);
    expect(doc.chunks[0].sourceUpdatedAt?.toISOString()).toBe("2026-11-20T11:00:00.000Z");
    expect(buildDayDocument("2026-11-21", [join], ctx)).toBeNull();
  });

  it("splits very long messages into several chunks with the same time", () => {
    const long: SlackMessage = { ts: ts("2026-11-20T12:00:00Z"), user: "U1", text: "word ".repeat(2000) };
    const doc = buildDayDocument("2026-11-20", [long], ctx)!;
    expect(doc.chunks.length).toBeGreaterThan(1);
    expect(new Set(doc.chunks.map(c => c.sourceUpdatedAt?.getTime())).size).toBe(1);
  });

  it("marks private conversations in metadata", () => {
    const doc = buildDayDocument("2026-11-20", [plainA], { ...ctx, channel: { ...channel, is_private: true } })!;
    expect(doc.metadata.private).toBe(true);
  });
});
