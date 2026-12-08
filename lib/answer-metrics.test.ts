import { describe, expect, it } from "vitest";
import { isMissingTable, percentile, summarizeQuality, type QualityRow } from "./answer-metrics";

const now = new Date("2026-12-05T12:00:00Z");
const row = (over: Partial<QualityRow> = {}): QualityRow => ({
  outcome: "answered",
  totalMs: 2000,
  firstTokenMs: 800,
  topScore: 0.7,
  cited: 2,
  invalidCitations: 0,
  unverifiedQuotes: 0,
  inputTokens: 1000,
  cacheReadTokens: 0,
  embeddingFailed: false,
  createdAt: new Date("2026-12-05T09:00:00Z"),
  feedback: null,
  ...over,
});

describe("answer quality summary", () => {
  it("takes nearest-rank percentiles", () => {
    const sorted = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(sorted, 0.5)).toBe(50);
    expect(percentile(sorted, 0.95)).toBe(95);
    expect(percentile([7], 0.95)).toBe(7);
    expect(percentile([], 0.5)).toBeNull();
  });

  it("computes rates over the right answers", () => {
    const s = summarizeQuality(
      [
        row(),
        row({ cited: 0 }),
        row({ invalidCitations: 1 }),
        row({ outcome: "no_knowledge", firstTokenMs: null, topScore: null, cited: 0 }),
      ],
      7,
      now
    );
    expect(s.answers).toBe(4);
    expect(s.noAnswerRate).toBe(0.25);
    // Citation rates count real answers only (3), not the "nothing found" reply.
    expect(s.citedRate).toBe(0.667);
    expect(s.citationIssueRate).toBe(0.333);
  });

  it("compares the retrieval scores behind helpful and unhelpful answers", () => {
    const s = summarizeQuality(
      [
        row({ feedback: "positive", topScore: 0.8 }),
        row({ feedback: "positive", topScore: 0.6 }),
        row({ feedback: "negative", topScore: 0.3 }),
        row({ feedback: null, topScore: 0.1 }),
      ],
      7,
      now
    );
    expect(s.feedback).toMatchObject({ rated: 3, helpful: 2, unhelpful: 1, helpfulRate: 0.667, helpfulTopScore: 0.7, unhelpfulTopScore: 0.3 });
  });

  it("reports the prompt cache hit rate and keyword fallbacks", () => {
    const s = summarizeQuality([row({ inputTokens: 200, cacheReadTokens: 800 }), row({ embeddingFailed: true, inputTokens: 1000 })], 7, now);
    expect(s.cacheHitRate).toBe(0.4);
    expect(s.keywordFallbackRate).toBe(0.5);
  });

  it("has one point per day, oldest first, including empty days", () => {
    const s = summarizeQuality([row(), row({ createdAt: new Date("2026-12-03T10:00:00Z"), outcome: "no_knowledge" })], 3, now);
    expect(s.daily.map((d) => d.day)).toEqual(["2026-12-03", "2026-12-04", "2026-12-05"]);
    expect(s.daily.map((d) => d.answers)).toEqual([1, 0, 1]);
    expect(s.daily[0].noAnswerRate).toBe(1);
    expect(s.daily[1].p95).toBeNull();
  });

  it("returns empty numbers for no answers", () => {
    const s = summarizeQuality([], 7, now);
    expect(s.answers).toBe(0);
    expect(s.noAnswerRate).toBeNull();
    expect(s.latency.p95).toBeNull();
  });

  it("recognises a missing table", () => {
    expect(isMissingTable({ code: "P2021" })).toBe(true);
    expect(isMissingTable({ message: 'relation "answer_metrics" does not exist' })).toBe(true);
    expect(isMissingTable({ code: "P2002" })).toBe(false);
  });
});
