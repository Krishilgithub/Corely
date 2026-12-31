/**
 * Stripe client and configuration (server only). Billing is optional: without STRIPE_SECRET_KEY the
 * billing endpoints answer 503 with BILLING_NOT_CONFIGURED_MESSAGE and the Billing tab says so.
 *
 * Env:
 *   STRIPE_SECRET_KEY              sk_live_… / sk_test_…
 *   STRIPE_WEBHOOK_SECRET          whsec_… from the webhook endpoint
 *   STRIPE_PRICE_TEAM_MONTHLY      recurring per-seat price ids
 *   STRIPE_PRICE_TEAM_ANNUAL
 *   STRIPE_PRICE_BUSINESS_MONTHLY
 *   STRIPE_PRICE_BUSINESS_ANNUAL
 *   STRIPE_PRICE_ENTERPRISE        optional: a custom price sales uses, so its subscriptions map to Enterprise
 */
import Stripe from "stripe";
import type { BillingInterval, PlanId } from "./plans";

export const BILLING_NOT_CONFIGURED_MESSAGE = "Billing isn't set up yet. Ask the Noviant team to finish the Stripe setup.";

export class BillingNotConfiguredError extends Error {
  constructor(message = BILLING_NOT_CONFIGURED_MESSAGE) {
    super(message);
    this.name = "BillingNotConfiguredError";
  }
}

export function isBillingConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

export function isWebhookConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET);
}

const globalStripe = globalThis as unknown as { corelyStripe?: { key: string; client: Stripe } };

/** The Stripe client. Throws BillingNotConfiguredError when STRIPE_SECRET_KEY is missing. */
export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new BillingNotConfiguredError();
  if (globalStripe.corelyStripe?.key !== key) {
    globalStripe.corelyStripe = {
      key,
      client: new Stripe(key, { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: "Noviant" } }),
    };
  }
  return globalStripe.corelyStripe.client;
}

const PRICE_ENV: Record<"team" | "business", Record<BillingInterval, string>> = {
  team: { month: "STRIPE_PRICE_TEAM_MONTHLY", year: "STRIPE_PRICE_TEAM_ANNUAL" },
  business: { month: "STRIPE_PRICE_BUSINESS_MONTHLY", year: "STRIPE_PRICE_BUSINESS_ANNUAL" },
};

/** The Stripe price for a self-serve plan, or null when its env var isn't set. */
export function priceIdFor(plan: PlanId, interval: BillingInterval): string | null {
  if (plan !== "team" && plan !== "business") return null;
  return process.env[PRICE_ENV[plan][interval]] || null;
}

/** Which plan/interval a Stripe price id belongs to (null for prices Noviant doesn't know). */
export function planForPriceId(priceId: string | null | undefined): { plan: PlanId; interval: BillingInterval | null } | null {
  if (!priceId) return null;
  for (const plan of ["team", "business"] as const) {
    for (const interval of ["month", "year"] as const) {
      if (process.env[PRICE_ENV[plan][interval]] === priceId) return { plan, interval };
    }
  }
  if (process.env.STRIPE_PRICE_ENTERPRISE && process.env.STRIPE_PRICE_ENTERPRISE === priceId) {
    return { plan: "enterprise", interval: null };
  }
  return null;
}

/** Which self-serve plan/interval combinations can be bought right now. */
export function checkoutAvailability(): Record<"team" | "business", Record<BillingInterval, boolean>> {
  const configured = isBillingConfigured();
  return {
    team: { month: configured && !!priceIdFor("team", "month"), year: configured && !!priceIdFor("team", "year") },
    business: { month: configured && !!priceIdFor("business", "month"), year: configured && !!priceIdFor("business", "year") },
  };
}
