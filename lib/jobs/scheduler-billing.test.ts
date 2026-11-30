/** billing.reconcile is kept queued once per UTC day by the scheduler tick (dedupe key = the day it runs). */
import { afterAll, describe, expect, it } from "vitest";
import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { billingReconcileDedupeKey, scheduleBillingReconcile } from "./scheduler";
import { BILLING_RECONCILE_JOB } from "./register/billing";

describe("billingReconcileDedupeKey", () => {
  it("names the UTC day of the run", () => {
    expect(billingReconcileDedupeKey(new Date("2099-03-04T05:00:00Z"))).toBe("billing.reconcile:2099-03-04");
  });
});

describeDb("daily billing.reconcile (DB)", () => {
  // Far-future dates so this never meets a real scheduler run in the shared test database.
  const day1 = new Date("2099-01-10T01:00:00Z");
  const keys = ["billing.reconcile:2099-01-10", "billing.reconcile:2099-01-11"];
  afterAll(async () => {
    await prisma.job.deleteMany({ where: { type: BILLING_RECONCILE_JOB, OR: [{ dedupeKey: { in: keys } }, { runAt: { gte: new Date("2099-01-01") } }] } });
  });

  it("every tick of a day returns the same queued job; after it ran, the next one is tomorrow's", async () => {
    const first = await scheduleBillingReconcile(day1);
    expect(first).toMatchObject({ type: BILLING_RECONCILE_JOB, dedupeKey: keys[0], status: "queued", deduped: false });
    expect(first.runAt.toISOString()).toBe("2099-01-10T05:00:00.000Z");

    const again = await scheduleBillingReconcile(new Date("2099-01-10T04:59:00Z"));
    expect(again).toMatchObject({ id: first.id, deduped: true });

    // It runs at 05:00 and finishes (the queue clears the key).
    await prisma.job.update({ where: { id: first.id }, data: { status: "succeeded", finishedAt: new Date(), dedupeKey: null } });
    const later = await scheduleBillingReconcile(new Date("2099-01-10T05:01:00Z"));
    expect(later).toMatchObject({ dedupeKey: keys[1], deduped: false });
    expect(later.id).not.toBe(first.id);
    expect(later.runAt.toISOString()).toBe("2099-01-11T05:00:00.000Z");
  });
});
