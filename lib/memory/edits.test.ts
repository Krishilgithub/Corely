import { describe, expect, it } from "vitest";
import { planReconcile } from "./extract";
import { originKey, withOriginBadge } from "./edits";
import { hiddenBadges, isExtractionOff, originKeyOf, visibleBadges, withTopic } from "./types";

const item = (type: "decision" | "fact", title: string, topic: string | null = null) => ({ type, title, detail: title, topic, date: null, confidence: 0.9 });

describe("corrections survive re-extraction (planReconcile)", () => {
  it("matches an edited row by its origin key even after its title and type changed, and never changes it", () => {
    const edited = {
      id: "e",
      type: "fact",
      title: "Annual per-seat plans only",
      content: "Corrected",
      badges: [`orig:${originKey("decision", "Charge per seat")}`],
      embedding: null,
      edited: true,
    };
    const plan = planReconcile([edited], [item("decision", "Charge per seat.")], [null]);
    expect(plan).toEqual({ keep: [{ id: "e", item: expect.objectContaining({ title: "Charge per seat." }), changed: false }], create: [], remove: [] });
  });

  it("keeps an edited row the document no longer mentions, removes unedited ones", () => {
    const rows = [
      { id: "e", type: "risk", title: "A", content: "A", badges: [], embedding: null, edited: true },
      { id: "u", type: "risk", title: "B", content: "B", badges: [], embedding: null },
    ];
    expect(planReconcile(rows, [], []).remove).toEqual(["u"]);
  });

  it("an edited row matched by title is kept unchanged", () => {
    const rows = [{ id: "e", type: "decision", title: "Use Okta", content: "Old", badges: ["topic:sso"], embedding: null, edited: true }];
    const plan = planReconcile(rows, [item("decision", "Use Okta", "sso")], [null]);
    expect(plan.keep).toEqual([{ id: "e", item: expect.anything(), changed: false }]);
  });
});

describe("hidden badges", () => {
  it("origin badges are hidden, carried by withTopic and added once for extracted rows only", () => {
    const badges = ["x", "topic:pricing", "orig:abc"];
    expect(visibleBadges(badges)).toEqual(["x"]);
    expect(hiddenBadges(badges)).toEqual(["orig:abc"]);
    expect(originKeyOf(badges)).toBe("abc");
    expect(withTopic(badges, "billing")).toEqual(["x", "orig:abc", "topic:billing"]);

    const extracted = { authorId: null, sourceDocumentId: "d", type: "decision", title: "Charge per seat", badges: [] };
    expect(withOriginBadge(["x"], extracted)).toEqual(["x", `orig:${originKey("decision", "charge  per seat!")}`]);
    expect(withOriginBadge(["x", "orig:abc"], extracted)).toEqual(["x", "orig:abc"]);
    expect(withOriginBadge(["x"], { ...extracted, authorId: "u" })).toEqual(["x"]);
    // The key is a hash: the extracted text itself is never stored.
    expect(originKey("decision", "Raise salaries")).not.toMatch(/salar/i);
  });

  it("extraction opt-out flags in Source.config", () => {
    expect(isExtractionOff({ memoryExtraction: "off" }, "d1")).toBe(true);
    expect(isExtractionOff({ memoryExtractionOffDocuments: ["d1"] }, "d1")).toBe(true);
    expect(isExtractionOff({ memoryExtractionOffDocuments: ["d1"] }, "d2")).toBe(false);
    expect(isExtractionOff(null, "d1")).toBe(false);
    expect(isExtractionOff([], "d1")).toBe(false);
  });
});
