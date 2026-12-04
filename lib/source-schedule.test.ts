import { describe, expect, it } from "vitest";
import { intervalLabel, nextSyncAfterChange, schedulePickOf } from "./source-schedule";

describe("source schedule", () => {
  const now = new Date("2026-12-04T10:00:00Z");

  it("reads the picker value from the source", () => {
    expect(schedulePickOf({ scheduleEnabled: false, syncIntervalMinutes: 60 })).toBe("off");
    expect(schedulePickOf({ scheduleEnabled: true, syncIntervalMinutes: 360 })).toBe("360");
    expect(schedulePickOf({})).toBe("60");
  });

  it("labels picker and connector intervals", () => {
    expect(intervalLabel(60)).toBe("Every hour");
    expect(intervalLabel(120)).toBe("Every 2 hours");
    expect(intervalLabel(2880)).toBe("Every 2 days");
    expect(intervalLabel(10)).toBe("Every 10 minutes");
  });

  it("schedules one interval after the last sync, or now when that has passed", () => {
    const last = new Date("2026-12-04T09:50:00Z");
    expect(nextSyncAfterChange(true, 60, last, now)?.toISOString()).toBe("2026-12-04T10:50:00.000Z");
    expect(nextSyncAfterChange(true, 5, last, now)?.toISOString()).toBe(now.toISOString());
    expect(nextSyncAfterChange(true, 60, null, now)?.toISOString()).toBe(now.toISOString());
  });

  it("clears the next sync when the schedule is off", () => {
    expect(nextSyncAfterChange(false, 60, null, now)).toBeNull();
  });
});
