import { describe, expect, it } from "vitest";
import { cleanSlackText, escapeSlack, renderSlackAnswer, splitText, toSlackMrkdwn, FEEDBACK_POSITIVE_ACTION } from "./format";
import { missingSlackScopes, readBotSettings } from "../settings";
import type { BotSource } from "../answer";

const src = (index: number, over: Partial<BotSource> = {}): BotSource => ({
  index,
  title: `Doc ${index}`,
  url: `https://notion.so/doc-${index}`,
  type: "notion_page",
  sourceType: "notion",
  sourceName: "Notion",
  documentId: `d${index}`,
  sourceId: "s1",
  chunkId: `c${index}`,
  snippet: "",
  confidenceLabel: "Fresh",
  confidenceScore: 90,
  updatedAt: new Date().toISOString(),
  cited: true,
  workspacePublic: true,
  ...over,
});

describe("toSlackMrkdwn", () => {
  it("links numbered citations to their sources and converts markdown", () => {
    const out = toSlackMrkdwn("## Plan\n**Launch** moved to *May* [1, 2].\n- one [3]", [src(1), src(2), { index: 3, url: null }]);
    expect(out).toContain("*Plan*");
    expect(out).toContain("*Launch* moved to _May_ <https://notion.so/doc-1|[1]><https://notion.so/doc-2|[2]>.");
    expect(out).toContain("• one [3]");
  });

  it("escapes &, < and > and keeps markdown links as Slack links", () => {
    const out = toSlackMrkdwn("a < b & c > d, see [the doc](https://x.test/a|b)");
    expect(out).toContain("a &lt; b &amp; c &gt; d");
    expect(out).toContain("<https://x.test/a%7Cb|the doc>");
  });

  it("does not treat <!channel>-style text from the model as a Slack mention", () => {
    expect(toSlackMrkdwn("<!channel> hi")).toBe("&lt;!channel&gt; hi");
  });
});

describe("cleanSlackText", () => {
  it("drops the bot mention and decodes Slack entities", () => {
    expect(cleanSlackText("<@UBOT> what did <@U2|jane> say in <#C1|eng> about <https://x.test|this> &amp; that?", "UBOT")).toBe(
      "what did @jane say in #eng about this (https://x.test) & that?"
    );
  });
});

describe("renderSlackAnswer", () => {
  it("renders answer, cited sources, private note and feedback buttons", () => {
    const msg = renderSlackAnswer(
      { text: "Yes [1].", sources: [src(1), src(2, { cited: false })], messageId: "m-1", openUrl: "https://corely.test/x", outcome: "answered" },
      { privateNote: "Only you can see this" }
    );
    const json = JSON.stringify(msg.blocks);
    expect(json).toContain("Doc 1");
    expect(json).not.toContain("Doc 2");
    expect(json).toContain("Only you can see this");
    const actions = msg.blocks.find((b) => b.type === "actions") as { elements: Array<{ action_id: string; value?: string; url?: string }> };
    expect(actions.elements.map((e) => e.action_id)).toContain(FEEDBACK_POSITIVE_ACTION);
    expect(actions.elements.find((e) => e.action_id === FEEDBACK_POSITIVE_ACTION)?.value).toBe("m-1");
    expect(actions.elements[0].url).toBe("https://corely.test/x");
    expect(msg.text).toBe("Yes .");
  });

  it("splits long answers into Slack-sized sections", () => {
    const long = Array.from({ length: 50 }, (_, i) => `Paragraph ${i} ${"word ".repeat(30)}`).join("\n\n");
    const parts = splitText(long, 2900);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 2900)).toBe(true);
  });
});

describe("bot settings", () => {
  it("defaults and validates workspace bot settings", () => {
    expect(readBotSettings({})).toEqual({ slack: { enabled: true, channelReplies: "auto" }, teams: { enabled: true, tenantId: null } });
    expect(
      readBotSettings({ bots: { slack: { enabled: false, channelReplies: "private" }, teams: { tenantId: "72F988BF-86F1-41AF-91AB-2D7CD011DB47" } } })
    ).toEqual({ slack: { enabled: false, channelReplies: "private" }, teams: { enabled: true, tenantId: "72f988bf-86f1-41af-91ab-2d7cd011db47" } });
    expect(readBotSettings({ bots: { teams: { tenantId: "not-a-guid" } } }).teams.tenantId).toBeNull();
  });

  it("lists the Slack scopes the bot still needs", () => {
    expect(missingSlackScopes("channels:read,im:history,users:read,users:read.email")).toEqual(["commands", "app_mentions:read", "chat:write"]);
    expect(escapeSlack("<&>")).toBe("&lt;&amp;&gt;");
  });
});
