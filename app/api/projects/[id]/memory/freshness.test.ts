import { describe, expect, it } from "vitest";
import { memoryFreshnessDate } from "./freshness";

describe("memoryFreshnessDate", () => {
  const createdAt = new Date("2026-11-01T00:00:00Z");
  const occurredAt = new Date("2026-06-01T00:00:00Z");

  it("uses the document's last edit in its tool, not when Noviant re-indexed it", () => {
    const doc = { sourceUpdatedAt: new Date("2025-01-01T00:00:00Z"), updatedAt: new Date("2026-11-29T00:00:00Z") };
    expect(memoryFreshnessDate({ occurredAt, createdAt }, doc)).toEqual(doc.sourceUpdatedAt);
  });

  it("falls back to the index time when the tool reported no edit time", () => {
    const doc = { sourceUpdatedAt: null, updatedAt: new Date("2026-11-29T00:00:00Z") };
    expect(memoryFreshnessDate({ occurredAt, createdAt }, doc)).toEqual(doc.updatedAt);
  });

  it("uses when the event happened for memories added by hand", () => {
    expect(memoryFreshnessDate({ occurredAt, createdAt }, null)).toEqual(occurredAt);
    expect(memoryFreshnessDate({ occurredAt: null, createdAt }, null)).toEqual(createdAt);
  });
});
