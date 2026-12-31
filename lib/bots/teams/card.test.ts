import { describe, expect, it } from "vitest";
import { cardAttachment, cleanTeamsText, renderTeamsAnswerCard, renderTeamsNoticeCard, toTeamsMarkdown, TEAMS_FEEDBACK_ACTION, ADAPTIVE_CARD_CONTENT_TYPE } from "./card";
import { teamsFeedbackOf, teamsQuestion, type TeamsActivity } from "./handler";
import { isAllowedServiceUrl } from "./api";
import type { BotSource } from "../answer";

const source = (index: number, over: Partial<BotSource> = {}): BotSource => ({
  index,
  title: `Spec [draft] ${index}`,
  url: `https://docs.google.com/d/${index}`,
  type: "google_doc",
  sourceType: "google_drive",
  sourceName: "Drive",
  documentId: `d${index}`,
  sourceId: "s",
  chunkId: `c${index}`,
  snippet: "",
  confidenceLabel: "Fresh",
  confidenceScore: 95,
  updatedAt: new Date().toISOString(),
  cited: true,
  workspacePublic: true,
  ...over,
});

describe("Adaptive Card rendering", () => {
  it("renders the answer, cited sources as links, the note and feedback actions", () => {
    const card = renderTeamsAnswerCard(
      { text: "# Decision\nWe ship in May [1].", sources: [source(1), source(2, { cited: false })], messageId: "m-1", openUrl: "https://corely.test/c", outcome: "answered" },
      { note: "Channel answers only use shared sources." }
    );
    expect(card).toMatchObject({ type: "AdaptiveCard", version: "1.5" });
    const texts = card.body.map((b) => b.text as string);
    expect(texts[0]).toBe("**Decision**\nWe ship in May [1].");
    expect(texts).toContain("Sources");
    expect(texts.some((t) => t.startsWith("[1] [Spec \\[draft\\] 1](https://docs.google.com/d/1) · Drive"))).toBe(true);
    expect(texts.some((t) => t.includes("Spec \\[draft\\] 2"))).toBe(false);
    expect(texts).toContain("Channel answers only use shared sources.");
    expect(card.actions?.[0]).toEqual({ type: "Action.OpenUrl", title: "Open in Noviant", url: "https://corely.test/c" });
    expect(card.actions?.[1]).toMatchObject({ type: "Action.Submit", data: { corelyAction: TEAMS_FEEDBACK_ACTION, messageId: "m-1", feedback: "positive" } });
    expect(cardAttachment(card).contentType).toBe(ADAPTIVE_CARD_CONTENT_TYPE);
    expect(JSON.stringify(card).length).toBeLessThan(28_000);
  });

  it("has no feedback buttons for notices or unanswered outcomes", () => {
    const card = renderTeamsAnswerCard({ text: "Budget used", sources: [], messageId: null, openUrl: "https://corely.test", outcome: "budget_exceeded" });
    expect(card.actions).toHaveLength(1);
    expect(renderTeamsNoticeCard("Hi", { title: "Link", url: "https://corely.test/l" }).actions).toEqual([
      { type: "Action.OpenUrl", title: "Link", url: "https://corely.test/l" },
    ]);
  });

  it("drops tables/HTML and caps very long answers", () => {
    expect(toTeamsMarkdown("| a | b |\n|---|---|\n<b>x</b>")).toBe("| a | b |\n\nx");
    expect(toTeamsMarkdown("x".repeat(20_000)).length).toBeLessThan(12_200);
  });
});

describe("Teams activities", () => {
  const base: TeamsActivity = {
    type: "message",
    id: "act-1",
    channelId: "msteams",
    serviceUrl: "https://smba.trafficmanager.net/amer/",
    text: "<at>Noviant</at> what did <at>Jane</at> decide?",
    from: { id: "29:abc", name: "Sam", aadObjectId: "aad-1" },
    recipient: { id: "28:bot", name: "Noviant" },
    conversation: { id: "19:chan@thread.tacv2;messageid=1", conversationType: "channel", tenantId: "TENANT" },
    entities: [
      { type: "mention", text: "<at>Noviant</at>", mentioned: { id: "28:bot", name: "Noviant" } },
      { type: "mention", text: "<at>Jane</at>", mentioned: { id: "29:jane", name: "Jane" } },
    ],
  };

  it("extracts the question without the bot mention", () => {
    expect(teamsQuestion(base)).toMatchObject({
      question: "what did @Jane decide?",
      conversationType: "channel",
      tenantId: "tenant",
      aadObjectId: "aad-1",
      activityId: "act-1",
    });
    expect(cleanTeamsText("Hi&nbsp;<b>there</b> &amp; you")).toBe("Hi there & you");
  });

  it("ignores other channels, non-Microsoft service URLs and card submits", () => {
    expect(teamsQuestion({ ...base, channelId: "webchat" })).toBeNull();
    expect(teamsQuestion({ ...base, serviceUrl: "https://evil.example.com/" })).toBeNull();
    expect(teamsQuestion({ ...base, value: { corelyAction: TEAMS_FEEDBACK_ACTION } })).toBeNull();
    expect(isAllowedServiceUrl("https://smba.trafficmanager.net/teams/")).toBe(true);
    expect(isAllowedServiceUrl("http://smba.trafficmanager.net/")).toBe(false);
    expect(isAllowedServiceUrl("https://trafficmanager.net.evil.com/")).toBe(false);
  });

  it("reads feedback submits", () => {
    const id = "6f1c0a2e-3b1d-4c55-9a0e-0d6b1c1f2a3b";
    expect(teamsFeedbackOf({ ...base, value: { corelyAction: TEAMS_FEEDBACK_ACTION, messageId: id, feedback: "negative" } })).toEqual({
      messageId: id,
      feedback: "negative",
    });
    expect(teamsFeedbackOf({ ...base, value: { corelyAction: TEAMS_FEEDBACK_ACTION, messageId: "x", feedback: "negative" } })).toBeNull();
  });
});
