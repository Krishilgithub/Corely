import { describe, expect, it } from "vitest";
import { projectInitials, projectTimeline } from "./types";

const now = new Date("2026-06-01T00:00:00Z");

describe("projectTimeline", () => {
  it("is none without a target date", () => {
    expect(projectTimeline({ startDate: "2026-01-01", targetDate: null, status: "active" }, now)).toEqual({ kind: "none" });
  });

  it("shows only the target when there is no usable start", () => {
    const t = projectTimeline({ startDate: null, targetDate: "2026-07-01", status: "active" }, now);
    expect(t).toMatchObject({ kind: "target", overdue: false });
    const bad = projectTimeline({ startDate: "2026-08-01", targetDate: "2026-07-01", status: "active" }, now);
    expect(bad.kind).toBe("target");
  });

  it("reports elapsed time between start and target, clamped to 0-100", () => {
    const mid = projectTimeline({ startDate: "2026-05-01T00:00:00Z", targetDate: "2026-07-01T00:00:00Z", status: "active" }, now);
    expect(mid.kind).toBe("range");
    if (mid.kind === "range") expect(mid.pct).toBeGreaterThan(40);
    const before = projectTimeline({ startDate: "2026-07-01", targetDate: "2026-09-01", status: "planning" }, now);
    if (before.kind === "range") expect(before.pct).toBe(0);
  });

  it("marks open projects past their target as overdue, but not finished ones", () => {
    const late = projectTimeline({ startDate: "2026-01-01", targetDate: "2026-03-01", status: "active" }, now);
    expect(late).toMatchObject({ kind: "range", pct: 100, overdue: true });
    const done = projectTimeline({ startDate: "2026-01-01", targetDate: "2026-03-01", status: "completed" }, now);
    expect(done).toMatchObject({ overdue: false, pct: 100 });
  });
});

describe("projectInitials", () => {
  it("prefers the key, then the name's initials", () => {
    expect(projectInitials({ name: "Atlas Migration", key: "ATL" })).toBe("ATL");
    expect(projectInitials({ name: "Atlas Migration", key: null })).toBe("AM");
    expect(projectInitials({ name: "Okta", key: null })).toBe("OK");
  });
});
