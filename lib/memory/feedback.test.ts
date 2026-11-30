import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { boostForScore, citedDocumentIds, FEEDBACK_HALF_LIFE_DAYS, MAX_BOOST, recomputeFeedbackScores, scoreFromRatings, feedbackBoost } from "./feedback";
import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { createAccessFixture } from "@/lib/test-access-fixtures";

const now = new Date("2026-11-30T12:00:00Z");
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

describe("feedback score", () => {
  it("is bounded to [-1, 1] however many ratings there are", () => {
    const many = Array.from({ length: 500 }, () => ({ feedback: "negative" as const, createdAt: now }));
    expect(scoreFromRatings(many, now)).toBe(-1);
    expect(scoreFromRatings(many.map((r) => ({ ...r, feedback: "positive" as const })), now)).toBe(1);
    expect(scoreFromRatings([], now)).toBe(0);
  });

  it("decays: a rating one half-life old counts half, beyond the window it counts nothing", () => {
    const fresh = scoreFromRatings([{ feedback: "positive", createdAt: now }], now);
    const half = scoreFromRatings([{ feedback: "positive", createdAt: daysAgo(FEEDBACK_HALF_LIFE_DAYS) }], now);
    expect(half).toBeCloseTo(fresh / 2, 3);
    expect(scoreFromRatings([{ feedback: "positive", createdAt: daysAgo(400) }], now)).toBe(0);
  });

  it("the retrieval boost stays within ±MAX_BOOST even for corrupt scores", () => {
    expect(boostForScore(1)).toBeCloseTo(1 + MAX_BOOST);
    expect(boostForScore(-1)).toBeCloseTo(1 - MAX_BOOST);
    expect(boostForScore(99)).toBeCloseTo(1 + MAX_BOOST);
    expect(boostForScore(Number.NaN)).toBe(1);
    expect(boostForScore(null)).toBe(1);
  });

  it("counts only cited sources when the answer recorded which were cited", () => {
    const a = "11111111-1111-1111-1111-111111111111";
    const b = "22222222-2222-2222-2222-222222222222";
    expect(citedDocumentIds([{ documentId: a, cited: true }, { documentId: b, cited: false }])).toEqual([a]);
    expect(citedDocumentIds([{ documentId: a }, { documentId: b }, { documentId: "nope" }])).toEqual([a, b]);
    expect(citedDocumentIds("x")).toEqual([]);
  });
});

describeDb("recomputeFeedbackScores (DB)", () => {
  let fx: Awaited<ReturnType<typeof createAccessFixture>>;
  beforeAll(async () => {
    fx = await createAccessFixture();
    const session = await prisma.chatSession.create({ data: { workspaceId: fx.workspace.id, title: "t", userId: fx.users.admin.id } });
    const answer = (feedback: string | null, cited: boolean) =>
      prisma.chatMessage.create({
        data: { sessionId: session.id, sender: "corely", text: "a", feedback, sources: [{ documentId: fx.docs.adminSlack, cited }] },
      });
    await answer("negative", true);
    await answer("negative", true);
    await answer("positive", true);
    await answer("positive", false); // not cited: ignored
    await answer(null, true); // unrated: ignored
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  it("nets the ratings of answers that cited the document, without touching updated_at", async () => {
    const before = await prisma.document.findUniqueOrThrow({ where: { id: fx.docs.adminSlack }, select: { updatedAt: true } });
    const scores = await recomputeFeedbackScores(fx.workspace.id, [fx.docs.adminSlack]);
    const score = scores.get(fx.docs.adminSlack)!;
    expect(score).toBeLessThan(0);
    expect(score).toBeGreaterThanOrEqual(-1);
    const after = await prisma.document.findUniqueOrThrow({ where: { id: fx.docs.adminSlack }, select: { updatedAt: true, feedbackScore: true } });
    expect(after.feedbackScore).toBe(score);
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    const boost = await feedbackBoost([fx.docs.adminSlack, fx.docs.devGmail]);
    expect(boost.get(fx.docs.adminSlack)).toBeLessThan(1);
    expect(boost.get(fx.docs.devGmail)).toBe(1);
  });

  it("ratings in another workspace never move this workspace's documents", async () => {
    const other = await createAccessFixture();
    try {
      const scores = await recomputeFeedbackScores(other.workspace.id, [fx.docs.adminSlack]);
      expect(scores.get(fx.docs.adminSlack)).toBe(0);
      // The UPDATE is workspace-scoped, so the real score is untouched.
      expect((await prisma.document.findUniqueOrThrow({ where: { id: fx.docs.adminSlack } })).feedbackScore).toBeLessThan(0);
    } finally {
      await other.cleanup();
    }
  });
});
