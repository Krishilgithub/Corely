import { describe, expect, it } from "vitest";
import { adaptiveThreshold, jaccard, mmrSelect, rankByScore, reciprocalRankFusion, wordSet, RRF_K } from "./fusion";

describe("reciprocalRankFusion", () => {
  it("sums 1/(k+rank) across lists", () => {
    const scores = reciprocalRankFusion([{ ids: ["a", "b", "c"] }, { ids: ["b", "a"] }]);
    expect(scores.get("a")).toBeCloseTo(1 / (RRF_K + 1) + 1 / (RRF_K + 2), 12);
    expect(scores.get("b")).toBeCloseTo(1 / (RRF_K + 2) + 1 / (RRF_K + 1), 12);
    expect(scores.get("c")).toBeCloseTo(1 / (RRF_K + 3), 12);
  });

  it("rewards agreement between retrievers over a single top rank", () => {
    // "x" is first in one list only; "y" is second in both.
    const ranked = rankByScore(reciprocalRankFusion([{ ids: ["x", "y"] }, { ids: ["z", "y"] }]));
    expect(ranked[0]).toBe("y");
  });

  it("applies list weights and counts duplicates within a list once", () => {
    const scores = reciprocalRankFusion([{ ids: ["a", "a", "b"], weight: 2 }], 10);
    expect(scores.get("a")).toBeCloseTo(2 / 11, 12);
    expect(scores.get("b")).toBeCloseTo(2 / 13, 12);
  });

  it("handles empty input", () => {
    expect(reciprocalRankFusion([]).size).toBe(0);
    expect(reciprocalRankFusion([{ ids: [] }]).size).toBe(0);
  });
});

describe("adaptiveThreshold", () => {
  it("returns Infinity when nothing clears the floor (→ no knowledge)", () => {
    expect(adaptiveThreshold([0.2, 0.18, 0.1])).toBe(Infinity);
    expect(adaptiveThreshold([])).toBe(Infinity);
    expect(adaptiveThreshold([Number.NaN])).toBe(Infinity);
  });

  it("is relative to the best match", () => {
    // top 0.6: min(0.45, 0.45) = 0.45, under the 0.5 ceiling
    expect(adaptiveThreshold([0.6, 0.5, 0.3])).toBeCloseTo(0.45, 10);
    // top 0.4: min(0.25, 0.3) = 0.25 → floor
    expect(adaptiveThreshold([0.4, 0.3])).toBeCloseTo(0.25, 10);
  });

  it("never demands more than the ceiling, so strong matches all pass", () => {
    expect(adaptiveThreshold([0.9, 0.55])).toBeCloseTo(0.5, 10);
  });

  it("is more lenient than the old fixed 0.55 for typical text-embedding-3-small scores", () => {
    const cutoff = adaptiveThreshold([0.52, 0.47, 0.41, 0.33]);
    expect(cutoff).toBeLessThan(0.55);
    expect([0.52, 0.47, 0.41, 0.33].filter((s) => s >= cutoff)).toEqual([0.52, 0.47, 0.41]);
  });

  it("accepts custom options", () => {
    expect(adaptiveThreshold([0.5], { floor: 0.6 })).toBe(Infinity);
    expect(adaptiveThreshold([0.8], { maxDrop: 0.05, relative: 0.99, ceiling: 1 })).toBeCloseTo(0.75, 10);
  });
});

describe("jaccard / wordSet", () => {
  it("measures word overlap", () => {
    expect(jaccard(wordSet("the launch slipped"), wordSet("The launch slipped!"))).toBe(1);
    expect(jaccard(wordSet("alpha beta"), wordSet("gamma delta"))).toBe(0);
    expect(jaccard(wordSet("alpha beta"), wordSet("beta gamma"))).toBeCloseTo(1 / 3, 10);
    expect(jaccard(new Set(), new Set())).toBe(0);
  });
});

describe("mmrSelect", () => {
  const c = (id: string, documentId: string, score: number, text: string) => ({ id, documentId, score, text });

  it("caps picks per document so one document cannot take every slot", () => {
    const candidates = [
      c("a1", "A", 1.0, "atlas launch timeline one"),
      c("a2", "A", 0.99, "atlas launch timeline two"),
      c("a3", "A", 0.98, "atlas launch timeline three"),
      c("a4", "A", 0.97, "atlas launch timeline four"),
      c("b1", "B", 0.5, "budget review notes"),
      c("c1", "C", 0.4, "hiring plan"),
    ];
    const picked = mmrSelect(candidates, { limit: 5, maxPerDocument: 2 });
    expect(picked.filter((id) => id.startsWith("a"))).toHaveLength(2);
    expect(picked).toContain("b1");
    expect(picked).toContain("c1");
    expect(picked[0]).toBe("a1");
  });

  it("prefers a diverse passage over a near-duplicate of one already picked", () => {
    const candidates = [
      c("x", "X", 1.0, "the launch moved to may because of the security review"),
      c("dup", "Y", 0.95, "the launch moved to may because of the security review"),
      c("other", "Z", 0.85, "pricing tiers were approved by finance in april"),
    ];
    expect(mmrSelect(candidates, { limit: 2 })).toEqual(["x", "other"]);
  });

  it("with lambda 1 is pure relevance order (cap still applies)", () => {
    const candidates = [c("a", "D1", 0.3, "a"), c("b", "D2", 0.9, "b"), c("c", "D3", 0.6, "c")];
    expect(mmrSelect(candidates, { limit: 3, lambda: 1 })).toEqual(["b", "c", "a"]);
  });

  it("returns fewer than limit when every remaining document is capped", () => {
    const candidates = [c("a", "D", 1, "one"), c("b", "D", 0.9, "two"), c("d", "D", 0.8, "three")];
    expect(mmrSelect(candidates, { limit: 3, maxPerDocument: 1 })).toEqual(["a"]);
  });

  it("handles empty input and zero limit", () => {
    expect(mmrSelect([], { limit: 3 })).toEqual([]);
    expect(mmrSelect([c("a", "D", 1, "x")], { limit: 0 })).toEqual([]);
  });
});
