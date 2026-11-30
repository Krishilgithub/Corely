import crypto from "crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { actAs, createAccessFixture, type AccessFixture } from "@/lib/test-access-fixtures";
import { prisma } from "@/lib/db";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

// A fake Stripe client: real webhook signature code, mocked API calls (no network, no real keys).
const fake = vi.hoisted(() => ({
  subscriptions: { retrieve: vi.fn() },
  customers: { create: vi.fn() },
  checkout: { sessions: { create: vi.fn() } },
  billingPortal: { sessions: { create: vi.fn() } },
}));
const realStripe = vi.hoisted(() => ({ webhooks: null as unknown as import("stripe").Stripe["webhooks"] }));
vi.mock("@/lib/billing/stripe", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/billing/stripe")>();
  const { default: Stripe } = await import("stripe");
  realStripe.webhooks = new Stripe("sk_test_not_a_real_key").webhooks;
  return {
    ...original,
    getStripe: () => {
      if (!process.env.STRIPE_SECRET_KEY) throw new original.BillingNotConfiguredError();
      return { ...fake, webhooks: realStripe.webhooks };
    },
  };
});

const { POST: webhook } = await import("./webhook/route");
const { POST: checkout } = await import("./checkout/route");
const { POST: portal } = await import("./portal/route");
const { PATCH: budget } = await import("./budget/route");
const { GET: usage } = await import("./usage/route");

const WEBHOOK_SECRET = "whsec_test_secret_for_unit_tests";
const ENV_KEYS = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PRICE_TEAM_MONTHLY", "STRIPE_PRICE_TEAM_ANNUAL", "STRIPE_PRICE_BUSINESS_MONTHLY", "STRIPE_PRICE_BUSINESS_ANNUAL"] as const;
const savedEnv: Record<string, string | undefined> = {};

function configureStripe() {
  process.env.STRIPE_SECRET_KEY = "sk_test_not_a_real_key";
  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.STRIPE_PRICE_TEAM_MONTHLY = "price_team_m";
  process.env.STRIPE_PRICE_TEAM_ANNUAL = "price_team_y";
  process.env.STRIPE_PRICE_BUSINESS_MONTHLY = "price_biz_m";
  delete process.env.STRIPE_PRICE_BUSINESS_ANNUAL;
}

beforeAll(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
});
afterAll(async () => {
  if (eventIds.length) await prisma.$executeRaw`DELETE FROM billing_events WHERE id = ANY(${eventIds})`.catch(() => undefined);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});
beforeEach(() => {
  configureStripe();
  vi.clearAllMocks();
});

const tag = () => crypto.randomBytes(4).toString("hex");
const periodEnd = Math.floor(Date.UTC(2027, 0, 15) / 1000);

function subscription(o: { id: string; customer: string; status?: string; price?: string; quantity?: number; workspaceId?: string }) {
  return {
    id: o.id,
    object: "subscription",
    status: o.status ?? "active",
    customer: o.customer,
    metadata: o.workspaceId ? { workspaceId: o.workspaceId, plan: "team" } : {},
    items: { object: "list", data: [{ id: `si_${o.id}`, price: { id: o.price ?? "price_team_m" }, quantity: o.quantity ?? 1, current_period_end: periodEnd }] },
  };
}

const eventIds: string[] = [];
function event(type: string, object: Record<string, unknown>, id = `evt_${tag()}`) {
  eventIds.push(id);
  return { id, object: "event", type, created: Math.floor(Date.now() / 1000), api_version: "2026-11-18", livemode: false, pending_webhooks: 1, request: null, data: { object } };
}

function signed(payload: string, secret = WEBHOOK_SECRET) {
  const header = realStripe.webhooks.generateTestHeaderString({ payload, secret });
  return new NextRequest("http://test/api/billing/webhook", { method: "POST", body: payload, headers: { "stripe-signature": header } });
}
const deliver = async (evt: ReturnType<typeof event>) => webhook(signed(JSON.stringify(evt)));
const json = async (res: Response) => (await res.json()) as { success: boolean; data?: Record<string, unknown>; error?: string };

describe("POST /api/billing/webhook: signature and configuration", () => {
  it("answers 503 when the webhook secret isn't configured", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    const res = await deliver(event("invoice.paid", {}));
    expect(res.status).toBe(503);
  });

  it("rejects a missing signature, a wrong secret and a tampered body", async () => {
    const payload = JSON.stringify(event("customer.subscription.updated", { id: "sub_x" }));
    const noHeader = new NextRequest("http://test/api/billing/webhook", { method: "POST", body: payload });
    expect((await webhook(noHeader)).status).toBe(400);
    expect((await webhook(signed(payload, "whsec_someone_else"))).status).toBe(400);

    const good = signed(payload);
    const tampered = new NextRequest("http://test/api/billing/webhook", {
      method: "POST",
      body: payload.replace("sub_x", "sub_y"),
      headers: { "stripe-signature": good.headers.get("stripe-signature")! },
    });
    expect((await webhook(tampered)).status).toBe(400);
    expect(fake.subscriptions.retrieve).not.toHaveBeenCalled();
  });
});

describeDb("POST /api/billing/webhook: events (DB)", () => {
  let wsA: { id: string };
  let wsB: { id: string };
  const t = tag();
  const custA = `cus_a_${t}`;
  const custB = `cus_b_${t}`;
  const subA = `sub_a_${t}`;

  beforeAll(async () => {
    wsA = await prisma.workspace.create({ data: { name: "B7 hook A", slug: `b7-hook-a-${t}` } });
    wsB = await prisma.workspace.create({ data: { name: "B7 hook B", slug: `b7-hook-b-${t}`, stripeCustomerId: custB } });
  });
  afterAll(async () => {
    for (const ws of [wsA, wsB]) {
      if (!ws) continue;
      await prisma.$executeRaw`DELETE FROM billing_events WHERE workspace_id = ${ws.id}::uuid`;
      await prisma.workspace.delete({ where: { id: ws.id } });
    }
  });

  it("checkout.session.completed puts the workspace on the subscribed plan and seats", async () => {
    fake.subscriptions.retrieve.mockResolvedValueOnce(subscription({ id: subA, customer: custA, quantity: 5, workspaceId: wsA.id }));
    const evt = event("checkout.session.completed", { id: "cs_1", object: "checkout.session", mode: "subscription", subscription: subA, customer: custA, client_reference_id: wsA.id, metadata: {} });
    const res = await deliver(evt);
    expect(res.status).toBe(200);
    expect((await json(res)).data?.outcome).toBe("processed");
    expect(fake.subscriptions.retrieve).toHaveBeenCalledWith(subA);

    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: wsA.id } });
    expect(ws).toMatchObject({ plan: "team", planStatus: "active", seatLimit: 5, stripeCustomerId: custA, stripeSubscriptionId: subA });
    expect(ws.currentPeriodEnd?.getTime()).toBe(periodEnd * 1000);
    expect(await prisma.auditLog.count({ where: { workspaceId: wsA.id, action: "billing.plan_change" } })).toBe(1);

    // Stripe redelivers the same event: nothing is applied twice.
    const again = await deliver(evt);
    expect(again.status).toBe(200);
    expect((await json(again)).data?.outcome).toBe("duplicate");
    expect(fake.subscriptions.retrieve).toHaveBeenCalledTimes(1);
    expect(await prisma.auditLog.count({ where: { workspaceId: wsA.id, action: "billing.plan_change" } })).toBe(1);
  });

  it("uses the subscription's current state, not the (possibly stale) copy in the event", async () => {
    fake.subscriptions.retrieve.mockResolvedValueOnce(subscription({ id: subA, customer: custA, quantity: 8, price: "price_biz_m" }));
    const stale = subscription({ id: subA, customer: custA, quantity: 3 });
    expect((await deliver(event("customer.subscription.updated", stale))).status).toBe(200);
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: wsA.id } });
    expect(ws).toMatchObject({ plan: "business", seatLimit: 8 });
  });

  it("invoice.payment_failed marks the workspace past due and records the failure for the grace period", async () => {
    fake.subscriptions.retrieve.mockResolvedValueOnce(subscription({ id: subA, customer: custA, status: "past_due", quantity: 8, price: "price_biz_m" }));
    const evt = event("invoice.payment_failed", { id: "in_1", object: "invoice", customer: custA, parent: { type: "subscription_details", subscription_details: { subscription: subA, metadata: {} } } });
    expect((await deliver(evt)).status).toBe(200);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: wsA.id } })).planStatus).toBe("past_due");
    const rows = await prisma.$queryRaw<Array<{ workspace_id: string; status: string }>>`SELECT workspace_id::text, status FROM billing_events WHERE id = ${evt.id}`;
    expect(rows[0]).toEqual({ workspace_id: wsA.id, status: "processed" });
  });

  it("a failed event answers 500 and is applied when Stripe retries it", async () => {
    fake.subscriptions.retrieve.mockRejectedValueOnce(new Error("Stripe is down"));
    const evt = event("invoice.paid", { id: "in_2", object: "invoice", customer: custA, parent: { type: "subscription_details", subscription_details: { subscription: subA, metadata: {} } } });
    expect((await deliver(evt)).status).toBe(500);

    fake.subscriptions.retrieve.mockResolvedValueOnce(subscription({ id: subA, customer: custA, status: "active", quantity: 8, price: "price_biz_m" }));
    const retry = await deliver(evt);
    expect(retry.status).toBe(200);
    expect((await json(retry)).data?.outcome).toBe("processed");
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: wsA.id } })).planStatus).toBe("active");
  });

  it("never applies a subscription to another customer's workspace named in its metadata", async () => {
    const subX = `sub_x_${t}`;
    // Metadata claims workspace B, but B belongs to a different Stripe customer.
    fake.subscriptions.retrieve.mockResolvedValueOnce(subscription({ id: subX, customer: `cus_unknown_${t}`, quantity: 50, workspaceId: wsB.id }));
    const res = await deliver(event("customer.subscription.created", { id: subX }));
    expect(res.status).toBe(200);
    const b = await prisma.workspace.findUniqueOrThrow({ where: { id: wsB.id } });
    expect(b).toMatchObject({ plan: "free", stripeSubscriptionId: null, seatLimit: null });
  });

  it("customer.subscription.deleted moves the workspace back to Free", async () => {
    fake.subscriptions.retrieve.mockResolvedValueOnce(subscription({ id: subA, customer: custA, status: "canceled", quantity: 8, price: "price_biz_m" }));
    expect((await deliver(event("customer.subscription.deleted", { id: subA }))).status).toBe(200);
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: wsA.id } });
    expect(ws).toMatchObject({ plan: "free", planStatus: "canceled", stripeSubscriptionId: null, seatLimit: null, stripeCustomerId: custA });
  });

  it("acknowledges events it doesn't handle", async () => {
    const res = await deliver(event("charge.refunded", { id: "ch_1" }));
    expect(res.status).toBe(200);
    expect((await json(res)).data?.outcome).toBe("ignored");
  });
});

describeDb("billing routes (DB)", () => {
  let fx: AccessFixture;
  const post = (path: string, body?: unknown) =>
    new NextRequest(`http://test${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
  const patch = (body: unknown) => new NextRequest("http://test/api/billing/budget", { method: "PATCH", body: JSON.stringify(body) });

  beforeAll(async () => {
    fx = await createAccessFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });
  afterEach(() => actAs(null));

  it("checkout and portal need billing:manage", async () => {
    actAs(fx.users.dev);
    expect((await checkout(post("/api/billing/checkout", { plan: "team", interval: "month", seats: 5 }))).status).toBe(403);
    expect((await portal(post("/api/billing/portal"))).status).toBe(403);
    actAs(null);
    expect((await checkout(post("/api/billing/checkout", { plan: "team", interval: "month", seats: 5 }))).status).toBe(401);
    expect(fake.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("answers 503 with a clear message when Stripe or the plan's price isn't configured", async () => {
    actAs(fx.users.admin);
    delete process.env.STRIPE_SECRET_KEY;
    const res = await checkout(post("/api/billing/checkout", { plan: "team", interval: "month", seats: 5 }));
    expect(res.status).toBe(503);
    expect((await json(res)).error).toMatch(/isn't set up yet/);
    expect((await portal(post("/api/billing/portal"))).status).toBe(503);

    configureStripe();
    const noPrice = await checkout(post("/api/billing/checkout", { plan: "business", interval: "year", seats: 5 }));
    expect(noPrice.status).toBe(503);
    expect((await json(noPrice)).error).toMatch(/Business plan \(yearly\)/);
  });

  it("won't sell fewer seats than the workspace has members", async () => {
    actAs(fx.users.admin);
    const res = await checkout(post("/api/billing/checkout", { plan: "team", interval: "month", seats: 2 }));
    expect(res.status).toBe(400);
    expect((await json(res)).error).toMatch(/at least 4 seats/);
  });

  it("portal needs a billing account first", async () => {
    actAs(fx.users.admin);
    expect((await portal(post("/api/billing/portal"))).status).toBe(409);
  });

  it("creates the customer once, starts a subscription checkout, then refuses a second subscription", async () => {
    actAs(fx.users.admin);
    const customerId = `cus_fx_${tag()}`;
    fake.customers.create.mockResolvedValueOnce({ id: customerId });
    fake.checkout.sessions.create.mockResolvedValueOnce({ id: "cs_test", url: "https://checkout.stripe.test/cs_test" });

    const res = await checkout(post("/api/billing/checkout", { plan: "team", interval: "year", seats: 6 }));
    expect(res.status).toBe(200);
    expect((await json(res)).data?.url).toBe("https://checkout.stripe.test/cs_test");
    const params = fake.checkout.sessions.create.mock.calls[0][0];
    expect(params).toMatchObject({
      mode: "subscription",
      customer: customerId,
      client_reference_id: fx.workspace.id,
      line_items: [{ price: "price_team_y", quantity: 6 }],
    });
    expect(params.success_url).toMatch(/^https?:\/\/[^/]+\/dashboard\/settings\/billing\?checkout=success$/);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: fx.workspace.id } })).stripeCustomerId).toBe(customerId);

    // Portal now works.
    fake.billingPortal.sessions.create.mockResolvedValueOnce({ url: "https://billing.stripe.test/p" });
    const p = await portal(post("/api/billing/portal"));
    expect(p.status).toBe(200);
    expect(fake.billingPortal.sessions.create.mock.calls[0][0]).toMatchObject({ customer: customerId });

    // The customer is reused, and a live subscription sends people to the portal instead.
    await prisma.workspace.update({ where: { id: fx.workspace.id }, data: { stripeSubscriptionId: `sub_fx_${tag()}`, planStatus: "active", plan: "team" } });
    const second = await checkout(post("/api/billing/checkout", { plan: "business", interval: "month", seats: 6 }));
    expect(second.status).toBe(409);
    expect(fake.customers.create).toHaveBeenCalledTimes(1);
  });

  it("AI budget: billing/settings managers only, saved in workspace settings", async () => {
    actAs(fx.users.dev);
    expect((await budget(patch({ monthlyBudgetUsd: 10 }))).status).toBe(403);

    actAs(fx.users.admin);
    expect((await budget(patch({ monthlyBudgetUsd: -5 }))).status).toBe(400);
    const ok = await budget(patch({ monthlyBudgetUsd: 25.5 }));
    expect(ok.status).toBe(200);
    let ws = await prisma.workspace.findUniqueOrThrow({ where: { id: fx.workspace.id } });
    expect((ws.settings as Record<string, unknown>).llmMonthlyBudgetUsd).toBe(25.5);

    expect((await budget(patch({ monthlyBudgetUsd: null }))).status).toBe(200);
    ws = await prisma.workspace.findUniqueOrThrow({ where: { id: fx.workspace.id } });
    expect((ws.settings as Record<string, unknown>).llmMonthlyBudgetUsd).toBeUndefined();
  });

  it("usage: everyone sees the plan and meters, only billing/settings managers see AI spend", async () => {
    actAs(fx.users.viewer);
    const v = (await json(await usage())).data!;
    expect(v.ai).toBeNull();
    expect((v.billing as { canManage: boolean }).canManage).toBe(false);
    expect((v.meters as Array<{ resource: string }>).some((m) => m.resource === "aiSpend")).toBe(false);

    actAs(fx.users.admin);
    const a = (await json(await usage())).data!;
    expect(a.ai).not.toBeNull();
    expect(a.billing).toMatchObject({ configured: true, canManage: true, checkout: { team: { month: true, year: true }, business: { month: true, year: false } } });
  });
});
