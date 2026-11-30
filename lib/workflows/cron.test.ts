import { describe, expect, it } from "vitest";
import { CronParseError, describeCron, fromWallTime, isValidCron, nextCronRun, parseCron, tzOffsetMinutes } from "./cron";

const iso = (d: Date | null) => d?.toISOString() ?? null;

describe("parseCron", () => {
  it("parses lists, ranges, steps and names", () => {
    const s = parseCron("*/15 9-17 * JAN,jul MON-FRI");
    expect([...s.minutes]).toEqual([0, 15, 30, 45]);
    expect([...s.hours]).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect([...s.months]).toEqual([1, 7]);
    expect([...s.daysOfWeek]).toEqual([1, 2, 3, 4, 5]);
    expect(parseCron("0 0 * * 7").daysOfWeek.has(0)).toBe(true);
    expect(parseCron("@daily").hours.has(0)).toBe(true);
  });
  it("rejects bad expressions", () => {
    for (const bad of ["", "* * * *", "60 * * * *", "* 24 * * *", "5-1 * * * *", "*/0 * * * *", "a b c d e", "1/2/3 * * * *"]) {
      expect(() => parseCron(bad)).toThrow(CronParseError);
      expect(isValidCron(bad)).toBe(false);
    }
  });
});

describe("nextCronRun (UTC)", () => {
  it("finds the next minute strictly after", () => {
    expect(iso(nextCronRun("*/5 * * * *", "UTC", new Date("2026-03-01T10:02:30Z")))).toBe("2026-03-01T10:05:00.000Z");
    expect(iso(nextCronRun("*/5 * * * *", "UTC", new Date("2026-03-01T10:05:00Z")))).toBe("2026-03-01T10:10:00.000Z");
  });
  it("rolls over days, months and years", () => {
    expect(iso(nextCronRun("0 9 * * 1-5", "UTC", new Date("2026-11-27T10:00:00Z")))).toBe("2026-11-30T09:00:00.000Z"); // Fri → Mon
    expect(iso(nextCronRun("0 0 1 1 *", "UTC", new Date("2026-06-01T00:00:00Z")))).toBe("2027-01-01T00:00:00.000Z");
    expect(iso(nextCronRun("0 12 29 2 *", "UTC", new Date("2026-03-01T00:00:00Z")))).toBe("2028-02-29T12:00:00.000Z");
  });
  it("matches either day field when both are restricted (Vixie semantics)", () => {
    // The 15th or any Monday.
    expect(iso(nextCronRun("0 8 15 * 1", "UTC", new Date("2026-12-01T09:00:00Z")))).toBe("2026-12-07T08:00:00.000Z");
    expect(iso(nextCronRun("0 8 15 * 1", "UTC", new Date("2026-12-14T09:00:00Z")))).toBe("2026-12-15T08:00:00.000Z");
  });
  it("returns null for impossible dates", () => {
    expect(nextCronRun("0 0 30 2 *", "UTC", new Date("2026-01-01T00:00:00Z"))).toBeNull();
  });
  it("rejects unknown time zones", () => {
    expect(() => nextCronRun("* * * * *", "Mars/Olympus")).toThrow(RangeError);
  });
});

describe("nextCronRun with time zones and DST", () => {
  it("uses the zone's wall clock", () => {
    // 09:00 in London in winter = 09:00Z, in summer = 08:00Z.
    expect(iso(nextCronRun("0 9 * * *", "Europe/London", new Date("2026-01-10T12:00:00Z")))).toBe("2026-01-11T09:00:00.000Z");
    expect(iso(nextCronRun("0 9 * * *", "Europe/London", new Date("2026-07-10T12:00:00Z")))).toBe("2026-07-11T08:00:00.000Z");
    expect(iso(nextCronRun("30 9 * * *", "Asia/Kolkata", new Date("2026-07-10T00:00:00Z")))).toBe("2026-07-10T04:00:00.000Z");
  });
  it("crosses spring-forward: daily 09:00 New York stays at 09:00 local", () => {
    // DST starts 2026-03-08 in the US.
    expect(iso(nextCronRun("0 9 * * *", "America/New_York", new Date("2026-03-07T15:00:00Z")))).toBe("2026-03-08T13:00:00.000Z");
    expect(iso(nextCronRun("0 9 * * *", "America/New_York", new Date("2026-03-06T15:00:00Z")))).toBe("2026-03-07T14:00:00.000Z");
  });
  it("runs a time skipped by the gap once, right after the change", () => {
    // 02:30 does not exist on 2026-03-08 in New York; it runs at 03:30 EDT (07:30Z).
    expect(iso(nextCronRun("30 2 * * *", "America/New_York", new Date("2026-03-08T05:00:00Z")))).toBe("2026-03-08T07:30:00.000Z");
    // And the next day at the normal 02:30 EDT.
    expect(iso(nextCronRun("30 2 * * *", "America/New_York", new Date("2026-03-08T07:30:00Z")))).toBe("2026-03-09T06:30:00.000Z");
  });
  it("runs an ambiguous fall-back time once, at the first occurrence", () => {
    // DST ends 2026-11-01: 01:30 happens at 05:30Z (EDT) and 06:30Z (EST).
    const first = nextCronRun("30 1 * * *", "America/New_York", new Date("2026-11-01T04:00:00Z"));
    expect(iso(first)).toBe("2026-11-01T05:30:00.000Z");
    expect(iso(nextCronRun("30 1 * * *", "America/New_York", first!))).toBe("2026-11-02T06:30:00.000Z");
  });
  it("computes offsets and wall-time conversions", () => {
    expect(tzOffsetMinutes(new Date("2026-07-01T00:00:00Z"), "America/New_York")).toBe(-240);
    expect(tzOffsetMinutes(new Date("2026-01-01T00:00:00Z"), "America/New_York")).toBe(-300);
    expect(fromWallTime(new Date("2026-11-01T01:30:00Z"), "America/New_York").toISOString()).toBe("2026-11-01T05:30:00.000Z");
  });
});

describe("describeCron", () => {
  it("describes common shapes", () => {
    expect(describeCron("0 9 * * 1-5", "Europe/London")).toBe("Weekdays at 09:00 London");
    expect(describeCron("0 * * * *")).toBe("Every hour");
    expect(describeCron("15 8 * * *")).toBe("Every day at 08:15 UTC");
    expect(describeCron("nonsense")).toBe("nonsense");
  });
});
