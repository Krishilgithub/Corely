import { describe, expect, it } from "vitest";
import { gapTerms, normalizeQuestion, summarizeTeams } from "./adoption";

describe("adoption helpers", () => {
  it("groups the same question however it's typed", () => {
    expect(normalizeQuestion("  What is our  SOC 2 timeline?? ")).toBe("what is our soc 2 timeline");
    expect(normalizeQuestion("What is our SOC 2 timeline")).toBe("what is our soc 2 timeline");
  });

  it("finds words that recur across questions, once per question, without filler words", () => {
    const terms = gapTerms([
      "What is our SOC 2 audit timeline?",
      "Who runs the SOC 2 audit?",
      "SOC 2 evidence: what is needed? soc soc",
      "What is the parental leave policy?",
    ]);
    expect(terms[0]).toEqual({ term: "soc", count: 3 });
    expect(terms).toContainEqual({ term: "audit", count: 2 });
    expect(terms.map((t) => t.term)).not.toContain("what");
    expect(terms.map((t) => t.term)).not.toContain("policy"); // only once
  });

  it("counts people per team, puts people without a team last, and counts multi-team people in each", () => {
    const people = [
      { id: "a", teams: [{ id: "t1", name: "Platform" }, { id: "t2", name: "Product" }] },
      { id: "b", teams: [{ id: "t1", name: "Platform" }] },
      { id: "c", teams: [] },
    ];
    const asked = new Map([
      ["a", { questions: 4, last: new Date("2026-12-04T10:00:00Z") }],
      ["c", { questions: 1, last: new Date("2026-12-01T10:00:00Z") }],
    ]);
    const rows = summarizeTeams(people, asked);
    expect(rows.map((r) => r.name)).toEqual(["Platform", "Product", "No team"]);
    expect(rows[0]).toMatchObject({ members: 2, active: 1, questions: 4, lastAskedAt: "2026-12-04T10:00:00.000Z" });
    expect(rows[2]).toMatchObject({ id: null, members: 1, active: 1, questions: 1 });
  });
});
