import { describe, expect, it } from "vitest";
import { PLANS, TRIAL_DAYS, TRIAL_SEATS, formatMb, normalisePlanId, planLimitLines, resolvePlan } from "./plans";

const base = { planStatus: "active", seatLimit: null as number | null, createdAt: new Date("2026-01-01T00:00:00Z") };
const now = new Date("2026-11-15T12:00:00Z");

describe("plan resolution", () => {
  it("maps legacy and unknown plan names", () => {
    expect(normalisePlanId("Growth")).toBe("team");
    expect(normalisePlanId("starter")).toBe("free");
    expect(normalisePlanId("something-else")).toBe("free");
    expect(normalisePlanId(null)).toBe("free");
  });

  it("free uses the fixed free limits and ignores a stray seat limit", () => {
    const r = resolvePlan({ ...base, plan: "free", seatLimit: 50 }, now);
    expect(r.plan.id).toBe("free");
    expect(r.limits).toEqual(PLANS.free.limits);
  });

  it("paid plans scale per-seat limits with seats bought", () => {
    const r = resolvePlan({ ...base, plan: "team", seatLimit: 4 }, now);
    expect(r.seats).toBe(4);
    expect(r.limits.seats).toBe(4);
    expect(r.limits.documents).toBe(4 * PLANS.team.perSeat!.documents!);
    expect(r.limits.questionsPerMonth).toBe(4 * PLANS.team.perSeat!.questionsPerMonth!);
    expect(r.limits.aiBudgetUsd).toBe(4 * PLANS.team.perSeat!.aiBudgetUsd!);
    expect(r.limits.sources).toBe(PLANS.team.limits.sources);
    // Business has unlimited sources.
    expect(resolvePlan({ ...base, plan: "business", seatLimit: 2 }, now).limits.sources).toBeNull();
  });

  it("a paid plan without a synced seat count gets the minimum, not unlimited", () => {
    const r = resolvePlan({ ...base, plan: "team", seatLimit: null }, now);
    expect(r.limits.seats).toBe(PLANS.team.minSeats);
  });

  it("a canceled subscription falls back to free", () => {
    const r = resolvePlan({ ...base, plan: "business", planStatus: "canceled", seatLimit: 10 }, now);
    expect(r.plan.id).toBe("free");
    expect(r.limits.seats).toBe(PLANS.free.limits.seats);
  });

  it("enterprise takes seats from the workspace and is otherwise unlimited", () => {
    const r = resolvePlan({ ...base, plan: "enterprise", seatLimit: 250 }, now);
    expect(r.limits.seats).toBe(250);
    expect(r.limits.documents).toBeNull();
    expect(resolvePlan({ ...base, plan: "enterprise" }, now).limits.seats).toBeNull();
  });

  it("signup trial: Team limits for TRIAL_DAYS, then Free", () => {
    const createdAt = new Date(now.getTime() - (TRIAL_DAYS - 1) * 86_400_000);
    const during = resolvePlan({ ...base, plan: "trial", createdAt }, now);
    expect(during.plan.id).toBe("team");
    expect(during.trial?.active).toBe(true);
    expect(during.limits.seats).toBe(TRIAL_SEATS);
    expect(during.limits.documents).toBe(TRIAL_SEATS * PLANS.team.perSeat!.documents!);

    const after = resolvePlan({ ...base, plan: "trial", createdAt: new Date(now.getTime() - (TRIAL_DAYS + 1) * 86_400_000) }, now);
    expect(after.plan.id).toBe("free");
    expect(after.trial?.active).toBe(false);
    expect(after.limits).toEqual(PLANS.free.limits);
  });
});

describe("plan copy is generated from the limits", () => {
  it("lists the real numbers", () => {
    expect(planLimitLines(PLANS.free)).toContain(`Up to ${PLANS.free.limits.seats} members`);
    expect(planLimitLines(PLANS.team)).toContain("10,000 indexed documents per seat");
    expect(planLimitLines(PLANS.business)).toContain("Unlimited connected sources");
    // SSO is on every plan (pricing FAQ): Enterprise must not sell it as an extra.
    expect(planLimitLines(PLANS.enterprise).join(" ")).not.toMatch(/SSO/);
  });

  it("annual pricing is the advertised 20% off", () => {
    for (const p of [PLANS.team, PLANS.business]) {
      expect(p.priceAnnualMonthlyUsd! / p.priceMonthlyUsd!).toBeCloseTo(0.8);
    }
  });

  it("formats storage", () => {
    expect(formatMb(250)).toBe("250 MB");
    expect(formatMb(2048)).toBe("2 GB");
  });
});
