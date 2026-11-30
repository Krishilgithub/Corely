/**
 * POST /api/billing/webhook — Stripe events. Public (Stripe calls it), so the only trust is the
 * Stripe-Signature header, verified against STRIPE_WEBHOOK_SECRET over the raw request body.
 * Processing is idempotent by event id (lib/billing/webhook.ts).
 */
import { NextRequest } from "next/server";
import type Stripe from "stripe";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getStripe, isWebhookConfigured } from "@/lib/billing/stripe";
import { processStripeEvent } from "@/lib/billing/webhook";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  if (!isWebhookConfigured()) {
    return errorResponse("Billing isn't set up yet: STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are required.", 503);
  }
  const signature = request.headers.get("stripe-signature");
  if (!signature) return errorResponse("Missing Stripe-Signature header", 400);

  // The signature covers the exact bytes Stripe sent: read the raw body, never re-serialized JSON.
  const body = await request.text();
  const stripe = getStripe();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, signature, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch {
    return errorResponse("Invalid signature", 400);
  }

  try {
    const outcome = await processStripeEvent(stripe, event);
    return successResponse({ received: true, outcome });
  } catch (err) {
    console.error("[billing] webhook event failed:", event.type, err instanceof Error ? err.name : "error");
    // 500 makes Stripe retry later; the event stays claimable because it was marked failed.
    return errorResponse("Event processing failed", 500);
  }
}
