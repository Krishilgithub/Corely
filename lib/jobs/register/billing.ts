/**
 * Job handlers owned by B7 (billing). Called once from lib/jobs/handlers.ts.
 *
 * billing.reconcile: re-reads every subscribed workspace's subscription from Stripe and writes its
 * plan, status, seats and period end. A safety net for webhooks that never arrived; enqueue it
 * daily (dedupe key "billing.reconcile:<YYYY-MM-DD>"). Without Stripe configured it does nothing.
 */
import { registerJobHandler } from "../registry";
import { getStripe, isBillingConfigured } from "@/lib/billing/stripe";
import { reconcileSubscriptions } from "@/lib/billing/webhook";

export const BILLING_RECONCILE_JOB = "billing.reconcile";

export function register(): void {
  registerJobHandler(BILLING_RECONCILE_JOB, async () => {
    if (!isBillingConfigured()) return { skipped: "billing not configured" };
    const result = await reconcileSubscriptions(getStripe());
    if (result.failed > 0 && result.failed === result.checked) {
      // Retried with backoff by the queue.
      throw new Error(`Couldn't reach Stripe for any of ${result.checked} subscriptions`);
    }
    return result;
  });
}
