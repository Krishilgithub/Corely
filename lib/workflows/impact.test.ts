import { describe, expect, it } from "vitest";
import { estimateMinutesPerRun, formatMinutes, hoursValue, minutesPerRun, runsPerWeek, successRate } from "./impact";
import { definitionSchema } from "./definition";

describe("time saved", () => {
  const steps = [{ type: "corely.ask" }, { type: "slack.post_message" }];

  it("estimates a run from its steps, and a workflow's own figure wins", () => {
    expect(estimateMinutesPerRun({ steps })).toBe(18);
    expect(minutesPerRun({ steps })).toBe(18);
    expect(minutesPerRun({ steps, minutesSaved: 45 })).toBe(45);
    expect(minutesPerRun({ steps, minutesSaved: 0 })).toBe(0);
    expect(estimateMinutesPerRun({ steps: [{ type: "condition" }, { type: "corely.start_workflow" }] })).toBe(0);
    expect(estimateMinutesPerRun({ steps: [{ type: "something.new" }] })).toBe(2);
  });

  it("formats minutes and hours plainly", () => {
    expect(formatMinutes(0)).toBe("0 min");
    expect(formatMinutes(45)).toBe("45 min");
    expect(formatMinutes(90)).toBe("1.5 h");
    expect(formatMinutes(100)).toBe("1.5 h");
    expect(formatMinutes(725)).toBe("12 h");
    expect(hoursValue(100)).toBe(1.5);
  });

  it("counts runs a week from a schedule", () => {
    expect(runsPerWeek({ type: "schedule", cron: "0 9 * * 1" })).toBe(1);
    expect(runsPerWeek({ type: "schedule", cron: "30 8 * * 1-5" })).toBe(5);
    expect(runsPerWeek({ type: "schedule", cron: "0 9 * * *" })).toBe(7);
    expect(runsPerWeek({ type: "schedule", cron: "0 9,17 * * 1,3" })).toBe(4);
    expect(runsPerWeek({ type: "schedule", cron: "0 9 1 * *" })).toBeCloseTo(7 / 30);
    expect(runsPerWeek({ type: "event" })).toBe(3);
    expect(runsPerWeek({ type: "manual" })).toBe(1);
  });

  it("success rate ignores runs still going", () => {
    expect(successRate({ succeeded: 0, failed: 0 })).toBeNull();
    expect(successRate({ succeeded: 9, failed: 1 })).toBe(90);
  });

  it("a definition may carry its own figure, within bounds", () => {
    expect(definitionSchema.parse({ steps: [], minutesSaved: 30 }).minutesSaved).toBe(30);
    expect(definitionSchema.safeParse({ steps: [], minutesSaved: 601 }).success).toBe(false);
    expect(definitionSchema.safeParse({ steps: [], minutesSaved: -1 }).success).toBe(false);
  });
});
