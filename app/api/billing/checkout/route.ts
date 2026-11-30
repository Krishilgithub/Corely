/**
 * POST /api/billing/checkout  { plan: "team" | "business", interval: "month" | "year", seats }
 * Starts a Stripe Checkout Session (subscription, per-seat quantity) and returns its URL.
 * Needs billing:manage. 503 when Stripe or the plan's price isn't configured.
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { appUrl } from "@/lib/app-url";
import { logAudit } from "@/lib/audit";
import { PLANS } from "@/lib/billing/plans";
import { countSeats } from "@/lib/billing/limits";
import { BILLING_NOT_CONFIGURED_MESSAGE, getStripe, isBillingConfigured, priceIdFor } from "@/lib/billing/stripe";
import { billingErrorResponse, logStripeError } from "../helpers";

export const dynamic = "force-dynamic";

const schema = z.object({
  plan: z.enum(["team", "business"]),
  interval: z.enum(["month", "year"]),
  seats: z.number().int().min(1).max(10_000),
});

/** Subscriptions in these states still bill; changes go through the Customer Portal instead. */
const LIVE_STATUSES = new Set(["active", "trialing", "past_due", "unpaid"]);

export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.BILLING_MANAGE);
    if (!isBillingConfigured()) return errorResponse(BILLING_NOT_CONFIGURED_MESSAGE, 503);

    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Choose a plan, billing period and seats", 400);
    const { plan: planId, interval, seats } = parsed.data;
    const plan = PLANS[planId];

    const price = priceIdFor(planId, interval);
    if (!price) {
      return errorResponse(`Billing for the ${plan.name} plan (${interval === "year" ? "yearly" : "monthly"}) isn't set up yet.`, 503);
    }
    if (plan.maxSeats !== null && seats > plan.maxSeats) {
      return errorResponse(`The ${plan.name} plan goes up to ${plan.maxSeats} seats. Contact us about Enterprise for more.`, 400);
    }
    const inUse = await countSeats(user.workspaceId);
    if (seats < inUse) {
      return errorResponse(`This workspace has ${inUse} members, so buy at least ${inUse} seats (or remove members first).`, 400);
    }

    const workspace = await prisma.workspace.findUniqueOrThrow({
      where: { id: user.workspaceId },
      select: { id: true, name: true, stripeCustomerId: true, stripeSubscriptionId: true, planStatus: true },
    });
    if (workspace.stripeSubscriptionId && LIVE_STATUSES.has(workspace.planStatus)) {
      return errorResponse("This workspace already has a subscription. Use Manage billing to change the plan or seats.", 409);
    }

    const stripe = getStripe();
    let customerId = workspace.stripeCustomerId;
    if (!customerId) {
      // The idempotency key stops two quick clicks from creating two customers for one workspace.
      const customer = await stripe.customers.create(
        { name: workspace.name, email: user.email, metadata: { workspaceId: workspace.id } },
        { idempotencyKey: `corely-customer-${workspace.id}` },
      );
      const saved = await prisma.workspace.updateMany({
        where: { id: workspace.id, stripeCustomerId: null },
        data: { stripeCustomerId: customer.id },
      });
      customerId = saved.count
        ? customer.id
        : (await prisma.workspace.findUniqueOrThrow({ where: { id: workspace.id }, select: { stripeCustomerId: true } })).stripeCustomerId!;
    }

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer: customerId,
      client_reference_id: workspace.id,
      line_items: [{ price, quantity: seats }],
      subscription_data: { metadata: { workspaceId: workspace.id, plan: planId } },
      metadata: { workspaceId: workspace.id, plan: planId },
      allow_promotion_codes: true,
      customer_update: { name: "auto", address: "auto" },
      success_url: appUrl("/dashboard/settings/billing?checkout=success"),
      cancel_url: appUrl("/dashboard/settings/billing?checkout=canceled"),
    });
    if (!session.url) throw new Error("Checkout session has no URL");

    await logAudit({
      workspaceId: workspace.id,
      userId: user.id,
      action: "billing.checkout_start",
      details: `Started checkout for ${plan.name} (${interval}ly), ${seats} ${seats === 1 ? "seat" : "seats"}`,
      targetType: "workspace",
      targetId: workspace.id,
      request,
    });

    return successResponse({ url: session.url });
  } catch (error) {
    const mapped = billingErrorResponse(error);
    if (mapped) return mapped;
    logStripeError("checkout", error);
    return errorResponse("Couldn't start checkout. Try again in a moment.", 502);
  }
}
