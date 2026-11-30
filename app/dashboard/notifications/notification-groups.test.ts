import { describe, expect, it } from "vitest";
import { dayLabel, groupByDay } from "./notification-groups";

const now = new Date(2026, 10, 30, 15, 0); // Mon 30 Nov 2026, local time

describe("dayLabel", () => {
  it("names today, yesterday and this week's weekdays", () => {
    expect(dayLabel(new Date(2026, 10, 30, 1, 0), now)).toBe("Today");
    expect(dayLabel(new Date(2026, 10, 29, 23, 0), now)).toBe("Yesterday");
    expect(dayLabel(new Date(2026, 10, 26, 9, 0), now)).toBe("Thursday");
  });

  it("uses a date for older items, with the year only when it differs", () => {
    expect(dayLabel(new Date(2026, 9, 2), now)).toBe("Friday, 2 October");
    expect(dayLabel(new Date(2025, 11, 31), now)).toBe("31 December 2025");
  });

  it("treats a clock slightly ahead as today", () => {
    expect(dayLabel(new Date(2026, 11, 1, 0, 5), now)).toBe("Today");
  });
});

describe("groupByDay", () => {
  it("keeps order and starts a new group when the day changes", () => {
    const items = [
      { id: "a", createdAt: new Date(2026, 10, 30, 14).toISOString() },
      { id: "b", createdAt: new Date(2026, 10, 30, 9).toISOString() },
      { id: "c", createdAt: new Date(2026, 10, 29, 20).toISOString() },
    ];
    const groups = groupByDay(items, now);
    expect(groups.map((g) => g.label)).toEqual(["Today", "Yesterday"]);
    expect(groups[0].items.map((i) => i.id)).toEqual(["a", "b"]);
  });

  it("returns no groups for no items", () => {
    expect(groupByDay([], now)).toEqual([]);
  });
});
