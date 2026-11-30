/**
 * Microsoft Graph change notifications (CON-05) for the Microsoft 365 connectors.
 * https://learn.microsoft.com/graph/change-notifications-delivery-webhooks
 *
 * After each sync the connector calls `ensureGraphSubscriptions` with the resources it wants to hear
 * about (Outlook: me/messages · Calendar: me/events · OneDrive/SharePoint: drives/{id}/root · Teams:
 * the most active channels and chats). Each subscription carries the source's clientState secret
 * (32 random bytes, stored encrypted in Source.config.notificationSecret) and is recorded in
 * Source.syncCursor (graphSubscriptions + graphSubscriptionIds for the webhook lookup).
 *
 * Graph validates notificationUrl/lifecycleNotificationUrl by POSTing `?validationToken=…`, which
 * app/api/webhooks/microsoft echoes as text/plain. Notifications whose clientState does not match
 * (constant-time) are dropped. Subscriptions expire (Outlook ≤ 7 days, drives ≤ 30 days, Teams 1 hour):
 * the `microsoft.subscriptions_renew` job renews them before expiry and reschedules itself; lifecycle
 * events (reauthorizationRequired, subscriptionRemoved) pull it forward, `missed` queues a full sync.
 * Notifications are only a trigger: the hinted sync re-reads changes through delta queries.
 */
import { randomBytes } from "node:crypto";
import type { Prisma, Source } from "@prisma/client";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { appUrl } from "@/lib/app-url";
import { safeEqual } from "@/lib/webhooks/verify";
import { enqueue, RescheduleJobError } from "@/lib/jobs/queue";
import {
  configOf,
  cursorOf,
  GraphClient,
  GraphError,
  graphClientForSource,
  mergeSyncCursor,
  MicrosoftAdminConsentError,
  MicrosoftConfigError,
  MicrosoftReconnectError,
  MICROSOFT_SOURCE_TYPES,
  shortError,
} from "./microsoft-graph";
import { SUBSCRIPTIONS_RENEW_JOB, subscriptionsRenewDedupeKey, type SubscriptionsRenewPayload } from "./microsoft-jobs";

export const WEBHOOK_PATH = "/api/webhooks/microsoft";
/** clientState may be at most 128 characters. */
const CLIENT_STATE_BYTES = 32;
const MINUTE = 60_000;

export interface StoredSubscription {
  id: string;
  resource: string;
  /** ISO time Graph will drop the subscription. */
  expiresAt: string;
}

export interface SubscriptionCursor {
  graphSubscriptions?: StoredSubscription[];
  graphSubscriptionIds?: string[];
  /** Resources the last sync asked for; the renewal job keeps exactly these alive. */
  graphResources?: string[];
  subscriptionError?: string;
  /** Set by a lifecycle notification: renew every subscription now, not only those near expiry. */
  subscriptionsReauthorize?: boolean;
}

/** Notifications need a public https URL Graph can reach. Off with MICROSOFT_GRAPH_NOTIFICATIONS=false. */
export function notificationsEnabled(): boolean {
  if (process.env.MICROSOFT_GRAPH_NOTIFICATIONS === "false") return false;
  return appUrl().startsWith("https://");
}

export function isTeamsResource(resource: string): boolean {
  return /^\/?(teams|chats)\//i.test(resource);
}

/** driveItem supports only "updated"; everything else we watch supports all three. */
export function changeTypeFor(resource: string): string {
  return /^\/?(drives\/[^/]+|me\/drive)\/root$/i.test(resource) ? "updated" : "created,updated,deleted";
}

/** Requested lifetime (below each resource's maximum). */
export function lifetimeMinutesFor(resource: string): number {
  if (isTeamsResource(resource)) return 55; // chatMessage: 60 minutes
  return 4200; // Outlook message/event ≤ 10080, driveItem ≤ 42300: renew well before
}

/** Renew this long before expiry: a third of the lifetime, at most 12 hours. */
export function renewBeforeMs(resource: string): number {
  return Math.min(12 * 60 * MINUTE, (lifetimeMinutesFor(resource) * MINUTE) / 3);
}

// ── clientState ───────────────────────────────────────────────────────────────

export function newClientState(): string {
  return randomBytes(CLIENT_STATE_BYTES).toString("base64url");
}

function storedSecret(config: unknown): string | null {
  const enc = (config as { notificationSecret?: unknown } | null)?.notificationSecret;
  if (typeof enc !== "string" || !enc) return null;
  try {
    return decrypt(enc);
  } catch {
    return null;
  }
}

/**
 * Webhook check: the notification's clientState equals this source's secret (constant-time).
 * Unknown sources, missing secrets and mismatches are all false.
 */
export function verifyGraphWebhookClientState(config: unknown, clientState: unknown): boolean {
  if (typeof clientState !== "string" || !clientState || clientState.length > 256) return false;
  return safeEqual(clientState, storedSecret(config));
}

async function ensureClientState(source: Pick<Source, "id" | "config">): Promise<string> {
  const existing = storedSecret(source.config);
  if (existing) return existing;
  const secret = newClientState();
  const current = await prisma.source.findUnique({ where: { id: source.id }, select: { config: true } });
  const config = { ...configOf(current ?? source), notificationSecret: encrypt(secret) };
  await prisma.source.update({ where: { id: source.id }, data: { config: config as Prisma.InputJsonObject } });
  return secret;
}

// ── Notification payloads ─────────────────────────────────────────────────────

export interface GraphNotification {
  subscriptionId: string;
  clientState: string | null;
  changeType: string | null;
  resource: string | null;
  lifecycleEvent: string | null;
  tenantId: string | null;
}

/** The notifications in a webhook body, shape-checked. At most `max`. */
export function parseNotifications(body: unknown, max = 200): GraphNotification[] {
  const value = (body as { value?: unknown } | null)?.value;
  if (!Array.isArray(value)) return [];
  const str = (v: unknown, len = 2000) => (typeof v === "string" && v.length <= len ? v : null);
  const out: GraphNotification[] = [];
  for (const item of value.slice(0, max)) {
    if (!item || typeof item !== "object") continue;
    const n = item as Record<string, unknown>;
    const subscriptionId = str(n.subscriptionId, 200);
    if (!subscriptionId) continue;
    out.push({
      subscriptionId,
      clientState: str(n.clientState, 256),
      changeType: str(n.changeType, 100),
      resource: str(n.resource),
      lifecycleEvent: str(n.lifecycleEvent, 100),
      tenantId: str(n.tenantId, 100),
    });
  }
  return out;
}

// ── Create / renew / delete ───────────────────────────────────────────────────

function expiryFor(resource: string, now = Date.now()): string {
  return new Date(now + lifetimeMinutesFor(resource) * MINUTE).toISOString();
}

async function createSubscription(client: GraphClient, resource: string, clientState: string): Promise<StoredSubscription> {
  const res = await client.post<{ id: string; expirationDateTime?: string }>("/subscriptions", {
    changeType: changeTypeFor(resource),
    notificationUrl: appUrl(WEBHOOK_PATH),
    lifecycleNotificationUrl: appUrl(WEBHOOK_PATH),
    resource,
    expirationDateTime: expiryFor(resource),
    clientState,
    latestSupportedTlsVersion: "v1_2",
  });
  return { id: res.id, resource, expiresAt: res.expirationDateTime ?? expiryFor(resource) };
}

async function renewSubscription(client: GraphClient, sub: StoredSubscription): Promise<StoredSubscription> {
  const res = await client.patch<{ expirationDateTime?: string }>(`/subscriptions/${encodeURIComponent(sub.id)}`, {
    expirationDateTime: expiryFor(sub.resource),
  });
  return { ...sub, expiresAt: res.expirationDateTime ?? expiryFor(sub.resource) };
}

function nextRenewalAt(subs: StoredSubscription[]): Date | null {
  if (!subs.length) return null;
  const at = Math.min(...subs.map(s => Date.parse(s.expiresAt) - renewBeforeMs(s.resource)));
  return new Date(Math.max(Date.now() + MINUTE, at));
}

async function scheduleRenewal(source: Pick<Source, "id" | "workspaceId">, subs: StoredSubscription[]): Promise<void> {
  const runAt = nextRenewalAt(subs);
  if (!runAt) return;
  await enqueue(SUBSCRIPTIONS_RENEW_JOB, { sourceId: source.id } satisfies SubscriptionsRenewPayload, {
    dedupeKey: subscriptionsRenewDedupeKey(source.id),
    workspaceId: source.workspaceId,
    runAt,
    maxAttempts: 5,
  });
}

export interface EnsureResult {
  subscriptions: StoredSubscription[];
  errors: string[];
}

/**
 * Bring the source's subscriptions in line with `desired`: delete ones no longer wanted, renew ones
 * close to expiry (re-create when Graph forgot them), create missing ones. Saves the result to the
 * cursor and schedules the renewal job. Never throws: notifications are an optimisation, the
 * schedule still syncs without them.
 */
export async function ensureGraphSubscriptions(
  client: GraphClient,
  source: Pick<Source, "id" | "workspaceId" | "config" | "syncCursor">,
  desired: string[],
  opts: { force?: boolean } = {}
): Promise<EnsureResult> {
  const errors: string[] = [];
  if (!notificationsEnabled()) return { subscriptions: [], errors };
  const wanted = [...new Set(desired)];
  const current = await prisma.source.findUnique({ where: { id: source.id }, select: { syncCursor: true } });
  const stored = cursorOf<SubscriptionCursor>(current ?? source).graphSubscriptions ?? [];
  const now = Date.now();
  const kept: StoredSubscription[] = [];

  let clientState: string;
  try {
    clientState = await ensureClientState(source);
  } catch (err) {
    return { subscriptions: stored, errors: [shortError(err)] };
  }

  for (const sub of stored) {
    if (!wanted.includes(sub.resource)) {
      await client.delete(`/subscriptions/${encodeURIComponent(sub.id)}`).catch(() => undefined);
      continue;
    }
    const expiresAt = Date.parse(sub.expiresAt);
    if (!opts.force && Number.isFinite(expiresAt) && expiresAt - now > renewBeforeMs(sub.resource)) {
      kept.push(sub);
      continue;
    }
    try {
      kept.push(await renewSubscription(client, sub));
    } catch (err) {
      if (err instanceof MicrosoftReconnectError || err instanceof MicrosoftConfigError) throw err;
      // 404: Graph dropped it (expired, or removed after a lifecycle event); re-created below.
      if (!(err instanceof GraphError && err.status === 404)) errors.push(`${sub.resource}: ${shortError(err)}`);
    }
  }

  for (const resource of wanted) {
    if (kept.some(s => s.resource === resource)) continue;
    try {
      kept.push(await createSubscription(client, resource, clientState));
    } catch (err) {
      if (err instanceof MicrosoftReconnectError || err instanceof MicrosoftConfigError) throw err;
      errors.push(`${resource}: ${shortError(err)}`);
    }
  }

  await mergeSyncCursor(source.id, {
    graphSubscriptions: kept,
    graphSubscriptionIds: kept.map(s => s.id),
    graphResources: wanted,
    subscriptionError: errors.length ? errors.slice(0, 3).join("; ").slice(0, 500) : undefined,
  });
  await scheduleRenewal(source, kept);
  return { subscriptions: kept, errors };
}

/** ensureGraphSubscriptions that also swallows auth errors (used at the end of a sync). */
export async function ensureGraphSubscriptionsQuietly(
  client: GraphClient,
  source: Pick<Source, "id" | "workspaceId" | "config" | "syncCursor">,
  desired: string[]
): Promise<void> {
  try {
    const { errors } = await ensureGraphSubscriptions(client, source, desired);
    if (errors.length) console.warn(`[Microsoft] Change notifications incomplete for source ${source.id}: ${errors[0]}`);
  } catch (err) {
    console.warn(`[Microsoft] Change notifications unavailable for source ${source.id}: ${shortError(err)}`);
  }
}

/** The `microsoft.subscriptions_renew` job: renew, then reschedule itself before the next expiry. */
export async function handleSubscriptionsRenew(payload: SubscriptionsRenewPayload, opts: { force?: boolean } = {}): Promise<void> {
  if (!payload?.sourceId) return;
  const source = await prisma.source.findUnique({ where: { id: payload.sourceId } });
  if (!source || !(MICROSOFT_SOURCE_TYPES as string[]).includes(source.type)) return;
  const cursor = cursorOf<SubscriptionCursor>(source);
  const resources = cursor.graphResources ?? [];
  if (!resources.length || !notificationsEnabled()) return;
  const force = opts.force || cursor.subscriptionsReauthorize === true;
  if (cursor.subscriptionsReauthorize) await mergeSyncCursor(source.id, { subscriptionsReauthorize: undefined });

  let subs: StoredSubscription[];
  try {
    const client = await graphClientForSource(source);
    ({ subscriptions: subs } = await ensureGraphSubscriptions(client, source, resources, { force }));
  } catch (err) {
    // A lost grant ends the chain; the next successful sync starts it again.
    if (err instanceof MicrosoftReconnectError || err instanceof MicrosoftConfigError || err instanceof MicrosoftAdminConsentError) return;
    throw err;
  }
  const next = nextRenewalAt(subs);
  if (next) throw new RescheduleJobError(Math.max(MINUTE, next.getTime() - Date.now()), "Next Graph subscription renewal");
}

/** Lifecycle event: renew/re-create now (reauthorizationRequired, subscriptionRemoved). */
export async function requestSubscriptionRenewal(source: Pick<Source, "id" | "workspaceId">): Promise<void> {
  await mergeSyncCursor(source.id, { subscriptionsReauthorize: true });
  await enqueue(SUBSCRIPTIONS_RENEW_JOB, { sourceId: source.id } satisfies SubscriptionsRenewPayload, {
    dedupeKey: subscriptionsRenewDedupeKey(source.id),
    workspaceId: source.workspaceId,
    runAt: new Date(),
    maxAttempts: 5,
  });
}

/**
 * Delete the source's subscriptions at Graph, for when the source is disconnected (otherwise Graph
 * keeps calling the webhook until they expire). Best effort: never throws.
 */
export async function deleteGraphSubscriptions(source: Source): Promise<"deleted" | "none" | "failed"> {
  const subs = cursorOf<SubscriptionCursor>(source).graphSubscriptions ?? [];
  if (!subs.length) return "none";
  try {
    const client = await graphClientForSource(source);
    let failed = 0;
    for (const sub of subs) {
      await client.delete(`/subscriptions/${encodeURIComponent(sub.id)}`).catch(err => {
        if (!(err instanceof GraphError && err.status === 404)) failed++;
      });
    }
    return failed ? "failed" : "deleted";
  } catch {
    return "failed";
  }
}

/** Teams resources from notifications, queued on the cursor for the next Teams sync (hints can be deduped away). */
export async function rememberPendingResources(sourceId: string, resources: string[], max = 300): Promise<void> {
  if (!resources.length) return;
  const current = await prisma.source.findUnique({ where: { id: sourceId }, select: { syncCursor: true } });
  const pending = (cursorOf<{ pendingResources?: string[] }>(current ?? { syncCursor: {} }).pendingResources ?? []).filter(
    (r): r is string => typeof r === "string"
  );
  const merged = [...new Set([...pending, ...resources])].slice(-max);
  await mergeSyncCursor(sourceId, { pendingResources: merged });
}
