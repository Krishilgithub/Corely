import crypto from "crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { PAST_DUE_GRACE_DAYS, PLANS } from "./plans";
import { assertWithinLimit, billingEnforced, countSeats, getBillingOverview, LimitExceededError, BYTES_PER_MB } from "./limits";

describe("billingEnforced", () => {
  const saved = process.env.BILLING_ENFORCEMENT;
  afterEach(() => {
    process.env.BILLING_ENFORCEMENT = saved;
  });
  it("follows BILLING_ENFORCEMENT and is off by default only under the test runner", () => {
    process.env.BILLING_ENFORCEMENT = "off";
    expect(billingEnforced()).toBe(false);
    process.env.BILLING_ENFORCEMENT = "on";
    expect(billingEnforced()).toBe(true);
    delete process.env.BILLING_ENFORCEMENT;
    expect(billingEnforced()).toBe(process.env.NODE_ENV !== "test");
  });
});

describeDb("plan limits (DB)", () => {
  const tag = crypto.randomBytes(5).toString("hex");
  let ws: { id: string };
  let owner: { id: string };
  const savedFlag = process.env.BILLING_ENFORCEMENT;

  const expectLimit = async (p: Promise<unknown>, resource: string) => {
    const err = await p.then(() => null, (e) => e);
    expect(err).toBeInstanceOf(LimitExceededError);
    expect((err as LimitExceededError).resource).toBe(resource);
    expect((err as LimitExceededError).message.length).toBeGreaterThan(20);
    return err as LimitExceededError;
  };
  const setPlan = (data: Prisma.WorkspaceUpdateInput) => prisma.workspace.update({ where: { id: ws.id }, data });

  beforeAll(async () => {
    process.env.BILLING_ENFORCEMENT = "on";
    ws = await prisma.workspace.create({ data: { name: `B7 ${tag}`, slug: `b7-limits-${tag}`, plan: "free" } });
    owner = await prisma.user.create({ data: { workspaceId: ws.id, email: `b7-owner-${tag}@example.test` } });
  });
  afterAll(async () => {
    process.env.BILLING_ENFORCEMENT = savedFlag;
    if (!ws) return;
    await prisma.$executeRaw`DELETE FROM billing_events WHERE workspace_id = ${ws.id}::uuid`;
    await prisma.source.deleteMany({ where: { workspaceId: ws.id } });
    await prisma.user.deleteMany({ where: { email: { contains: tag } } });
    await prisma.workspace.delete({ where: { id: ws.id } });
  });
  beforeEach(async () => {
    await setPlan({ plan: "free", planStatus: "active", seatLimit: null });
  });

  it("seats: counts active people once, skips deactivated, includes members from other workspaces", async () => {
    await prisma.user.create({ data: { workspaceId: ws.id, email: `b7-gone-${tag}@example.test`, status: "deactivated" } });
    expect(await countSeats(ws.id)).toBe(1);
    await prisma.user.create({ data: { workspaceId: ws.id, email: `b7-two-${tag}@example.test` } });

    // A person whose home workspace is elsewhere but who is an invited member here.
    const otherWs = await prisma.workspace.create({ data: { name: "other", slug: `b7-other-${tag}` } });
    try {
      const guest = await prisma.user.create({ data: { workspaceId: otherWs.id, email: `b7-guest-${tag}@example.test` } });
      await prisma.membership.create({ data: { userId: guest.id, workspaceId: ws.id, status: "invited" } });
      // A home-workspace member with an explicit membership row counts once.
      await prisma.membership.create({ data: { userId: owner.id, workspaceId: ws.id, status: "active" } });
      expect(await countSeats(ws.id)).toBe(3);

      // Free = 3 seats: full.
      await expectLimit(assertWithinLimit(ws.id, "seats"), "seats");
      await setPlan({ plan: "team", seatLimit: 4 });
      await expect(assertWithinLimit(ws.id, "seats")).resolves.toBeUndefined();
      await expectLimit(assertWithinLimit(ws.id, "seats", 2), "seats");
    } finally {
      await prisma.user.deleteMany({ where: { workspaceId: otherWs.id } });
      await prisma.workspace.delete({ where: { id: otherWs.id } });
    }
  });

  it("sources", async () => {
    const limit = PLANS.free.limits.sources!;
    await prisma.source.createMany({
      data: Array.from({ length: limit - 1 }, (_, i) => ({ workspaceId: ws.id, userId: owner.id, type: "notion", name: `S${i}` })),
    });
    await expect(assertWithinLimit(ws.id, "sources")).resolves.toBeUndefined();
    await prisma.source.create({ data: { workspaceId: ws.id, userId: owner.id, type: "notion", name: "last" } });
    const err = await expectLimit(assertWithinLimit(ws.id, "sources"), "sources");
    expect(err.limit).toBe(limit);
    expect(err.message).toContain("Free plan");
    await setPlan({ plan: "business", seatLimit: 1 });
    await expect(assertWithinLimit(ws.id, "sources")).resolves.toBeUndefined();
  });

  it("documents and storage", async () => {
    const source = await prisma.source.findFirstOrThrow({ where: { workspaceId: ws.id } });
    const limit = PLANS.free.limits.documents!;
    await prisma.document.createMany({
      data: Array.from({ length: limit - 1 }, (_, i) => ({ workspaceId: ws.id, sourceId: source.id, externalId: `d${i}`, title: `d${i}`, rawContent: "x".repeat(1000) })),
    });
    await expect(assertWithinLimit(ws.id, "documents")).resolves.toBeUndefined();
    await expectLimit(assertWithinLimit(ws.id, "documents", 2), "documents");

    // ~1 MB stored so far; adding more than the remaining room fails.
    const room = PLANS.free.limits.storageMb! * BYTES_PER_MB - (limit - 1) * 1000;
    await expect(assertWithinLimit(ws.id, "storage", room)).resolves.toBeUndefined();
    await expectLimit(assertWithinLimit(ws.id, "storage", room + 1), "storage");
  });

  it("questions this month, and the plan's AI allowance", async () => {
    const session = await prisma.chatSession.create({ data: { workspaceId: ws.id, title: "t", userId: owner.id } });
    const limit = PLANS.free.limits.questionsPerMonth!;
    const lastMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1) - 86_400_000);
    await prisma.chatMessage.createMany({
      data: [
        ...Array.from({ length: limit - 1 }, () => ({ sessionId: session.id, sender: "user", text: "q" })),
        // Not counted: answers, and last month's questions.
        ...Array.from({ length: 5 }, () => ({ sessionId: session.id, sender: "assistant", text: "a" })),
        ...Array.from({ length: 5 }, () => ({ sessionId: session.id, sender: "user", text: "old", createdAt: lastMonth })),
      ],
    });
    await expect(assertWithinLimit(ws.id, "questions")).resolves.toBeUndefined();
    await prisma.chatMessage.create({ data: { sessionId: session.id, sender: "user", text: "q" } });
    await expectLimit(assertWithinLimit(ws.id, "questions"), "questions");

    // On Team (1 seat) questions are fine, until the AI allowance is spent.
    await setPlan({ plan: "team", seatLimit: 1 });
    await expect(assertWithinLimit(ws.id, "questions")).resolves.toBeUndefined();
    await prisma.llmUsage.create({
      data: { workspaceId: ws.id, feature: "ask", model: "claude-test", inputTokens: 1, outputTokens: 1, costUsd: PLANS.team.perSeat!.aiBudgetUsd! },
    });
    const err = await expectLimit(assertWithinLimit(ws.id, "questions"), "questions");
    expect(err.message).toContain("AI usage");
  });

  it("past due: works during the grace period, read-only after it, fine again once paid", async () => {
    await setPlan({ plan: "team", seatLimit: 10, planStatus: "past_due" });
    const event = (id: string, type: string, daysAgo: number) =>
      prisma.$executeRaw`INSERT INTO billing_events (id, type, workspace_id, status, stripe_created)
        VALUES (${id}, ${type}, ${ws.id}::uuid, 'processed', now() - make_interval(days => ${daysAgo}))`;

    await event(`evt_paid_${tag}`, "invoice.paid", 40);
    await event(`evt_fail1_${tag}`, "invoice.payment_failed", 2);
    await expect(assertWithinLimit(ws.id, "sources")).resolves.toBeUndefined();
    const during = await getBillingOverview(ws.id, { includeSpend: false });
    expect(during.plan.readOnly).toBe(false);
    expect(during.plan.graceEndsAt).not.toBeNull();

    // The first failure after the last payment dates the grace period.
    await event(`evt_fail0_${tag}`, "invoice.payment_failed", PAST_DUE_GRACE_DAYS + 1);
    const err = await expectLimit(assertWithinLimit(ws.id, "sources"), "sources");
    expect(err.message).toContain("read-only");
    expect((await getBillingOverview(ws.id, { includeSpend: false })).plan.readOnly).toBe(true);

    await event(`evt_paid2_${tag}`, "invoice.paid", 0);
    await setPlan({ planStatus: "active" });
    await expect(assertWithinLimit(ws.id, "sources")).resolves.toBeUndefined();
  });

  it("unpaid (Stripe stopped retrying) is read-only straight away", async () => {
    await setPlan({ plan: "team", seatLimit: 10, planStatus: "unpaid" });
    await expectLimit(assertWithinLimit(ws.id, "documents"), "documents");
  });

  it("BILLING_ENFORCEMENT=off allows everything", async () => {
    process.env.BILLING_ENFORCEMENT = "off";
    try {
      await expect(assertWithinLimit(ws.id, "seats", 1000)).resolves.toBeUndefined();
    } finally {
      process.env.BILLING_ENFORCEMENT = "on";
    }
  });

  it("overview reports meters against the plan, with spend only when asked", async () => {
    const without = await getBillingOverview(ws.id, { includeSpend: false });
    expect(without.plan.id).toBe("free");
    expect(without.meters.map((m) => m.resource)).toEqual(["seats", "sources", "documents", "questions", "storage"]);
    expect(without.meters.find((m) => m.resource === "documents")?.limit).toBe(PLANS.free.limits.documents);
    const withSpend = await getBillingOverview(ws.id, { includeSpend: true });
    const ai = withSpend.meters.find((m) => m.resource === "aiSpend");
    expect(ai?.limit).toBe(PLANS.free.limits.aiBudgetUsd);
    expect(ai?.used).toBeGreaterThan(0);
  });
});
