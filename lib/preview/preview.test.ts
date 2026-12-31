import { describe, expect, it } from "vitest";
import { SAMPLE_AGENTS, budgetTone, draftAgentFromSentence, findSampleAgent } from "./agents";
import { forecastMonth } from "./controls";
import { cumulativeByDay, niceScale } from "@/app/dashboard/settings/components/SpendForecast";
import { automationTools, isIdle } from "@/app/dashboard/catalogue/Catalogue";
import { previewSteps } from "@/app/dashboard/agents/components/NewAgent";

describe("agent drafts from a sentence", () => {
  it("picks the tools, team and trigger the sentence names", () => {
    const d = draftAgentFromSentence("When a Zendesk ticket is tagged outage, check recent GitHub deploys and open a Linear issue if it's a real bug.");
    expect(d.sources).toEqual(expect.arrayContaining(["zendesk", "github", "linear"]));
    expect(d.tools.find((t) => t.connector === "linear")?.mode).toBe("approval");
    expect(d.team).toBe("Engineering");
    expect(d.trigger.kind).toBe("new_item");
    expect(d.questions.length).toBeGreaterThan(0);
    expect(d.questions.length).toBeLessThanOrEqual(3);
  });

  it("reads a schedule and falls back to Slack when no tool is named", () => {
    const d = draftAgentFromSentence("Every Monday, write a short summary of what happened last week");
    expect(d.trigger).toEqual({ kind: "schedule", label: "Every monday at 9:00" });
    expect(d.sources).toEqual(["slack"]);
  });

  it("previews a run that reads every source and stops before acting", () => {
    const d = draftAgentFromSentence("When a refund request arrives in Intercom, check the order in HubSpot and draft a reply.");
    const steps = previewSteps(d);
    expect(steps.filter((s) => s.kind === "read").map((s) => s.connector)).toEqual(d.sources);
    expect(steps.some((s) => s.kind === "decide")).toBe(true);
    expect(steps.find((s) => s.connector === "intercom" && s.kind !== "read")?.kind).toBe("approval");
  });
});

describe("budgets", () => {
  it("warns from 80% and errors once the budget is reached", () => {
    expect(budgetTone(10, 100)).toBe("ok");
    expect(budgetTone(80, 100)).toBe("warning");
    expect(budgetTone(100, 100)).toBe("error");
  });

  it("forecasts the month from the daily average so far", () => {
    expect(forecastMonth(100, 10, 31)).toBe(310);
    expect(forecastMonth(5, 0, 31)).toBeNull();
  });

  it("builds a running total for this month only, filling quiet days", () => {
    const daily = [
      { day: "2026-11-30", costUsd: 50 },
      { day: "2026-12-01", costUsd: 2 },
      { day: "2026-12-03", costUsd: 3.5 },
    ];
    expect(cumulativeByDay(daily, 4, "2026-12")).toEqual([2, 2, 5.5, 5.5]);
  });
});

describe("catalogue", () => {
  it("lists the tools an automation touches and leaves Noviant's own steps out", () => {
    const steps = ["corely.ask", "slack.post_message", "condition", "email.send", "linear.create_issue", "slack.post_message"].map((type, i) => ({ key: `s${i}`, type, config: {} }));
    expect(automationTools({ definition: { steps } })).toEqual(["slack", "gmail", "linear"]);
  });

  it("calls something idle only when it is live and hasn't run in 30 days", () => {
    expect(isIdle({ state: "live", runs30d: 0 })).toBe(true);
    expect(isIdle({ state: "paused", runs30d: 0 })).toBe(false);
    expect(isIdle({ state: "live", runs30d: 3 })).toBe(false);
  });

  it("has sample agents with unique ids that can be found", () => {
    const ids = SAMPLE_AGENTS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(findSampleAgent("oncall-triage")?.name).toBe("On-call triage");
    expect(findSampleAgent("missing")).toBeUndefined();
  });
});

describe("niceScale", () => {
  it("uses round gridlines with the top at or above the largest value", () => {
    expect(niceScale(346)).toEqual({ top: 400, ticks: [0, 200, 400] });
    expect(niceScale(90)).toEqual({ top: 100, ticks: [0, 50, 100] });
    expect(niceScale(1).top).toBeGreaterThanOrEqual(1);
  });
});
