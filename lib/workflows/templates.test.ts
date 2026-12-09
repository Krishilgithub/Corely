import { describe, expect, it } from "vitest";
import { matchTemplate, templateMinutesPerWeek, TEMPLATES, TEAM_LABEL } from "./templates";
import { validateCandidate } from "./composer";

describe("workflow templates", () => {
  it.each(TEMPLATES.map((t) => [t.id, t] as const))("%s saves as a valid workflow", (_id, t) => {
    const checked = validateCandidate({
      title: t.draft.title,
      desc: t.draft.desc,
      icon: t.draft.icon,
      enabled: false,
      trigger: t.draft.trigger,
      definition: { steps: t.draft.steps, ...(t.draft.minutesSaved !== undefined ? { minutesSaved: t.draft.minutesSaved } : {}) },
    });
    if (!checked.ok) throw new Error(checked.error);
    expect(checked.draft.enabled).toBe(false);
  });

  it("ids are unique and every team has a template", () => {
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length);
    for (const team of Object.keys(TEAM_LABEL)) expect(TEMPLATES.some((t) => t.team === team)).toBe(true);
  });

  it("says how much time a template gives back a week", () => {
    const brief = TEMPLATES.find((t) => t.id === "leadership-brief")!;
    expect(templateMinutesPerWeek(brief)).toBe(60);
    const blockers = TEMPLATES.find((t) => t.id === "blocker-alert")!;
    expect(templateMinutesPerWeek(blockers)).toBe(75);
  });

  it("matches a sentence to the closest template, or nothing", () => {
    expect(matchTemplate("Send me the deals that went quiet so I can follow up")?.id).toBe("deal-followups");
    expect(matchTemplate("Every Friday record our decisions in memory")?.id).toBe("decision-log");
    expect(matchTemplate("Water the office plants")).toBeNull();
  });
});
