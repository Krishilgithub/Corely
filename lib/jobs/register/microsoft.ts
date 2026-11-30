/**
 * Job handlers for Microsoft 365: Outlook, OneDrive/SharePoint, Teams, Outlook Calendar (Wave 3b agent D3).
 * Called once from lib/jobs/handlers.ts.
 *
 *  - microsoft.subscriptions_renew: keeps a source's Microsoft Graph change-notification subscriptions
 *    alive. Each sync queues it (one per source, deduped) before the earliest expiry; the handler renews
 *    (or re-creates) the subscriptions and reschedules itself. Lifecycle notifications pull it forward.
 *    It ends when the source is deleted, its grant is gone, or notifications are off.
 */
import { registerJobHandler } from "../registry";
import { SUBSCRIPTIONS_RENEW_JOB, type SubscriptionsRenewPayload } from "@/modules/sources/connectors/microsoft-jobs";

export function register(): void {
  registerJobHandler<SubscriptionsRenewPayload>(SUBSCRIPTIONS_RENEW_JOB, async payload => {
    const { handleSubscriptionsRenew } = await import("@/modules/sources/connectors/microsoft-subscriptions");
    await handleSubscriptionsRenew(payload);
  });
}
