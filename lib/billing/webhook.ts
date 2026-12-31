/**
 * Stripe webhook processing (ENT-26). app/api/billing/webhook verifies the signature, then calls
 * `processStripeEvent`.
 *
 * - Idempotent by event id: each event is claimed in `billing_events` (prisma/sql/032_billing.sql).
 *   A processed event is never applied twice; a failed one is retried when Stripe redelivers it.
 * - Order-proof: Stripe doesn't guarantee delivery order, so instead of trusting the event's copy we
 *   fetch the subscription's current state from Stripe and write that to the workspace.
 */
import type Stripe from "stripe";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { isPlanId, type PlanId } from "./plans";
import { planForPriceId } from "./stripe";

/** Events the webhook acts on. Configure the Stripe endpoint to send exactly these. */
export const HANDLED_EVENT_TYPES = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
] as const;

export type ProcessOutcome = "processed" | "ignored" | "duplicate";

/** Claims the event for processing. False when it was already processed (or is being processed right now). */
export async function claimEvent(event: Pick<Stripe.Event, "id" | "type" | "created">): Promise<boolean> {
  const created = new Date(event.created * 1000);
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    INSERT INTO billing_events (id, type, stripe_created)
    VALUES (${event.id}, ${event.type}, ${created})
    ON CONFLICT (id) DO UPDATE SET status = 'processing', received_at = now(), error = NULL
      WHERE billing_events.status = 'failed'
         OR (billing_events.status = 'processing' AND billing_events.received_at < now() - interval '5 minutes')
    RETURNING id`);
  return rows.length > 0;
}

async function finishEvent(id: string, status: "processed" | "ignored" | "failed", workspaceId: string | null, error?: string) {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE billing_events
       SET status = ${status}, workspace_id = coalesce(${workspaceId}::uuid, workspace_id),
           processed_at = now(), error = ${error ?? null}
     WHERE id = ${id}`);
}

const idOf = (value: string | { id: string } | null | undefined): string | null =>
  value == null ? null : typeof value === "string" ? value : value.id;

/** Stripe subscription status → Workspace.planStatus. */
export function planStatusFor(status: Stripe.Subscription.Status): string {
  switch (status) {
    case "active":
    case "trialing":
      return status;
    case "past_due":
    case "paused":
      return "past_due";
    case "unpaid":
      return "unpaid";
    case "canceled":
    case "incomplete_expired":
      return "canceled";
    default:
      return "incomplete";
  }
}

type WorkspaceRef = { id: string; plan: string; planStatus: string; stripeCustomerId: string | null; stripeSubscriptionId: string | null };
const WS_SELECT = { id: true, plan: true, planStatus: true, stripeCustomerId: true, stripeSubscriptionId: true } as const;

/**
 * The workspace a subscription belongs to. The workspace id we put in the metadata is only trusted
 * when that workspace has no Stripe customer yet or the same one.
 */
async function workspaceForSubscription(sub: Stripe.Subscription, hintWorkspaceId?: string | null): Promise<WorkspaceRef | null> {
  const customerId = idOf(sub.customer);
  const candidates = [hintWorkspaceId, sub.metadata?.workspaceId].filter((v): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v));
  for (const id of candidates) {
    const ws = await prisma.workspace.findUnique({ where: { id }, select: WS_SELECT });
    if (ws && (!ws.stripeCustomerId || ws.stripeCustomerId === customerId)) return ws;
  }
  if (customerId) {
    const ws = await prisma.workspace.findUnique({ where: { stripeCustomerId: customerId }, select: WS_SELECT });
    if (ws) return ws;
  }
  return prisma.workspace.findUnique({ where: { stripeSubscriptionId: sub.id }, select: WS_SELECT });
}

/** Writes a subscription's current state to its workspace. Returns the workspace id, or null when ignored. */
export async function syncSubscription(sub: Stripe.Subscription, hintWorkspaceId?: string | null): Promise<string | null> {
  const ws = await workspaceForSubscription(sub, hintWorkspaceId);
  if (!ws) {
    console.warn("[billing] no workspace for subscription", sub.id);
    return null;
  }
  const customerId = idOf(sub.customer);
  const status = planStatusFor(sub.status);

  if (status === "canceled") {
    // An older subscription ending must not downgrade a workspace that has moved to a newer one.
    if (ws.stripeSubscriptionId && ws.stripeSubscriptionId !== sub.id) return ws.id;
    await prisma.workspace.update({
      where: { id: ws.id },
      data: { plan: "free", planStatus: "canceled", stripeSubscriptionId: null, seatLimit: null, currentPeriodEnd: null },
    });
    if (ws.plan !== "free" || ws.planStatus !== "canceled") {
      await logAudit({
        workspaceId: ws.id,
        action: "billing.subscription_canceled",
        details: `Subscription ended; workspace moved from ${ws.plan} to free`,
        targetType: "workspace",
        targetId: ws.id,
      });
    }
    return ws.id;
  }
  // Checkout hasn't collected the first payment yet: nothing to grant.
  if (status === "incomplete") return ws.id;

  const items = sub.items?.data ?? [];
  const item = items[0];
  const mapped = planForPriceId(item?.price?.id);
  const metaPlan = sub.metadata?.plan;
  const plan: PlanId | null = mapped?.plan ?? (isPlanId(metaPlan) && metaPlan !== "free" ? metaPlan : null);
  if (!plan) console.warn("[billing] subscription price is not a known Noviant plan; keeping the current plan", sub.id);
  const seats = items.reduce((n, i) => n + (i.quantity ?? 1), 0) || 1;
  const periodEnds = items.map((i) => i.current_period_end).filter((n): n is number => typeof n === "number");
  const currentPeriodEnd = periodEnds.length ? new Date(Math.max(...periodEnds) * 1000) : null;

  await prisma.workspace.update({
    where: { id: ws.id },
    data: {
      ...(plan ? { plan } : {}),
      planStatus: status,
      seatLimit: seats,
      currentPeriodEnd,
      stripeSubscriptionId: sub.id,
      ...(customerId && !ws.stripeCustomerId ? { stripeCustomerId: customerId } : {}),
    },
  });
  if ((plan && plan !== ws.plan) || status !== ws.planStatus) {
    await logAudit({
      workspaceId: ws.id,
      action: "billing.plan_change",
      details: `Plan ${ws.plan} (${ws.planStatus}) → ${plan ?? ws.plan} (${status}), ${seats} ${seats === 1 ? "seat" : "seats"}`,
      targetType: "workspace",
      targetId: ws.id,
      metadata: { subscriptionId: sub.id, seats },
    });
  }
  return ws.id;
}

/** Applies one verified event. Returns the workspace it touched (for the event log). */
async function applyEvent(stripe: Stripe, event: Stripe.Event): Promise<{ workspaceId: string | null; ignored: boolean }> {
  const fetchSub = (id: string) => stripe.subscriptions.retrieve(id);

  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      if (session.mode !== "subscription") return { workspaceId: null, ignored: true };
      const subId = idOf(session.subscription);
      if (!subId) return { workspaceId: null, ignored: true };
      const hint = session.client_reference_id ?? session.metadata?.workspaceId ?? null;
      return { workspaceId: await syncSubscription(await fetchSub(subId), hint), ignored: false };
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const sub = event.data.object;
      return { workspaceId: await syncSubscription(await fetchSub(sub.id)), ignored: false };
    }
    case "invoice.paid":
    case "invoice.payment_failed": {
      const invoice = event.data.object;
      const subId = idOf(invoice.parent?.subscription_details?.subscription);
      if (!subId) {
        const ws = invoice.customer
          ? await prisma.workspace.findUnique({ where: { stripeCustomerId: idOf(invoice.customer) ?? "" }, select: { id: true } })
          : null;
        return { workspaceId: ws?.id ?? null, ignored: true };
      }
      return { workspaceId: await syncSubscription(await fetchSub(subId)), ignored: false };
    }
    default:
      return { workspaceId: null, ignored: true };
  }
}

/**
 * Processes a verified event exactly once. Throws when applying it failed (the route answers 500 so
 * Stripe retries later).
 */
export async function processStripeEvent(stripe: Stripe, event: Stripe.Event): Promise<ProcessOutcome> {
  if (!(await claimEvent(event))) return "duplicate";
  try {
    const { workspaceId, ignored } = await applyEvent(stripe, event);
    await finishEvent(event.id, ignored ? "ignored" : "processed", workspaceId);
    return ignored ? "ignored" : "processed";
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 500) : "unknown error";
    await finishEvent(event.id, "failed", null, message).catch(() => undefined);
    throw err;
  }
}

/** Re-reads every subscribed workspace's subscription from Stripe (the billing.reconcile job). */
export async function reconcileSubscriptions(stripe: Stripe): Promise<{ checked: number; failed: number }> {
  const workspaces = await prisma.workspace.findMany({
    where: { stripeSubscriptionId: { not: null } },
    select: { id: true, stripeSubscriptionId: true },
  });
  let failed = 0;
  for (const ws of workspaces) {
    try {
      await syncSubscription(await stripe.subscriptions.retrieve(ws.stripeSubscriptionId!), ws.id);
    } catch (err) {
      failed++;
      console.error("[billing] reconcile failed for a workspace:", err instanceof Error ? err.message : "unknown error");
    }
  }
  return { checked: workspaces.length, failed };
}
