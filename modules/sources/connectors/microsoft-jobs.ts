/**
 * Microsoft 365 job types, kept free of imports so lib/jobs/register/microsoft.ts and the connectors can
 * both name them. Handlers live in microsoft-subscriptions.ts and are loaded lazily.
 */

/** Keeps a Microsoft source's Graph change-notification subscriptions alive (renews before expiry). */
export const SUBSCRIPTIONS_RENEW_JOB = "microsoft.subscriptions_renew";

export function subscriptionsRenewDedupeKey(sourceId: string): string {
  return `${SUBSCRIPTIONS_RENEW_JOB}:${sourceId}`;
}

export interface SubscriptionsRenewPayload {
  sourceId: string;
}
