/**
 * Gmail push notifications (CON-05) through Google Cloud Pub/Sub.
 *
 * Gmail has no webhooks of its own: `users.watch` tells Gmail to publish a message to a Pub/Sub topic
 * whenever the mailbox changes, and a Pub/Sub push subscription POSTs it to /api/webhooks/gmail with
 * a Google-signed OIDC token. The message only says { emailAddress, historyId }; the hinted Gmail
 * sync then reads the change feed (history.list) as usual.
 *
 * Off unless GMAIL_PUBSUB_TOPIC ("projects/<project>/topics/<topic>") and
 * GMAIL_PUBSUB_SERVICE_ACCOUNT (the push subscription's service account email) are set; the scheduled
 * sync works either way. GMAIL_PUBSUB_AUDIENCE overrides the expected token audience (default: the
 * endpoint URL, which is Pub/Sub's default audience).
 *
 * State: Source.syncCursor.gmailWatch { emailAddress, topic, expiration, historyId, renewedAt } (the
 * cursor is server-only). A watch lasts 7 days; the google.gmail_watch_renew job renews it a day
 * before it expires and reschedules itself, like the Drive channel renewal.
 */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { google, type gmail_v1 } from "googleapis";
import type { Source } from "@prisma/client";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { enqueue, RescheduleJobError } from "@/lib/jobs/queue";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { errorStatus } from "@/lib/retry";
import { authorizedGoogleClient, googleCall, GoogleReconnectError, mergeSyncCursor, shortError } from "./google-auth";
import { GMAIL_WATCH_RENEW_JOB, gmailWatchRenewDedupeKey, type GmailWatchRenewPayload } from "./google-jobs";

const PRODUCT = "Gmail" as const;
export const GMAIL_WEBHOOK_PATH = "/api/webhooks/gmail";
/** Renew a watch this long before it expires (Gmail watches last 7 days). */
export const GMAIL_WATCH_RENEW_BEFORE_MS = 24 * 3600_000;
/** A burst of mailbox changes becomes one sync. */
export const GMAIL_PUSH_DEBOUNCE_MS = 30_000;
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";

export interface GmailPushConfig {
  topic: string;
  serviceAccount: string;
  audience: string;
}

/** Push settings, or null when push is off (env vars missing, or no public HTTPS address). */
export function gmailPushConfig(): GmailPushConfig | null {
  const topic = process.env.GMAIL_PUBSUB_TOPIC?.trim();
  const serviceAccount = process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT?.trim().toLowerCase();
  if (!topic || !serviceAccount) return null;
  if (!/^projects\/[^/]+\/topics\/[^/]+$/.test(topic)) return null;
  const endpoint = appUrl(GMAIL_WEBHOOK_PATH);
  if (!endpoint.startsWith("https://") || /\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(endpoint)) return null;
  return { topic, serviceAccount, audience: process.env.GMAIL_PUBSUB_AUDIENCE?.trim() || endpoint };
}

export interface GmailWatchState {
  emailAddress: string;
  topic: string;
  /** Epoch ms. */
  expiration: number;
  historyId?: string;
  renewedAt: string;
}

export function readGmailWatch(syncCursor: unknown): GmailWatchState | null {
  const w = (syncCursor as { gmailWatch?: Partial<GmailWatchState> } | null)?.gmailWatch;
  if (!w || typeof w.emailAddress !== "string" || typeof w.topic !== "string") return null;
  const expiration = Number(w.expiration);
  return Number.isFinite(expiration) ? ({ ...w, expiration } as GmailWatchState) : null;
}

async function scheduleRenewal(source: Pick<Source, "id" | "workspaceId">, watch: GmailWatchState): Promise<void> {
  const runAt = new Date(Math.max(Date.now() + 60_000, watch.expiration - GMAIL_WATCH_RENEW_BEFORE_MS));
  await enqueue(GMAIL_WATCH_RENEW_JOB, { sourceId: source.id } satisfies GmailWatchRenewPayload, {
    dedupeKey: gmailWatchRenewDedupeKey(source.id),
    workspaceId: source.workspaceId,
    runAt,
    maxAttempts: 5,
  });
}

/** Call users.watch and store the result. Throws on provider errors. */
export async function renewGmailWatch(gmail: gmail_v1.Gmail, sourceId: string, mailbox: string, config: GmailPushConfig): Promise<GmailWatchState> {
  const res = await googleCall(PRODUCT, () =>
    gmail.users.watch({ userId: "me", requestBody: { topicName: config.topic, labelFilterBehavior: "exclude", labelIds: ["SPAM", "TRASH"] } })
  );
  const expiration = Number(res.data.expiration);
  const watch: GmailWatchState = {
    emailAddress: mailbox.toLowerCase(),
    topic: config.topic,
    expiration: Number.isFinite(expiration) && expiration > 0 ? expiration : Date.now() + 7 * 24 * 3600_000,
    historyId: res.data.historyId ?? undefined,
    renewedAt: new Date().toISOString(),
  };
  await mergeSyncCursor(sourceId, { gmailWatch: watch, gmailWatchError: undefined });
  return watch;
}

/**
 * Make sure the mailbox has a live watch on the configured topic and a renewal job queued. Called at
 * the end of each Gmail sync. Never throws: push is an optimisation, the schedule keeps syncing.
 */
export async function ensureGmailWatch(
  gmail: gmail_v1.Gmail,
  source: Pick<Source, "id" | "workspaceId">,
  mailbox: string,
  now = Date.now()
): Promise<"active" | "renewed" | "off" | "failed"> {
  const config = gmailPushConfig();
  if (!config) return "off";
  try {
    const row = await prisma.source.findUnique({ where: { id: source.id }, select: { syncCursor: true } });
    let watch = readGmailWatch(row?.syncCursor);
    let outcome: "active" | "renewed" = "active";
    if (!watch || watch.topic !== config.topic || watch.emailAddress !== mailbox.toLowerCase() || watch.expiration - now < GMAIL_WATCH_RENEW_BEFORE_MS) {
      watch = await renewGmailWatch(gmail, source.id, mailbox, config);
      outcome = "renewed";
    }
    await scheduleRenewal(source, watch);
    return outcome;
  } catch (err) {
    if (err instanceof GoogleReconnectError) return "failed";
    // Usually: the topic doesn't exist or gmail-api-push@system.gserviceaccount.com can't publish to it.
    const message = shortError(err);
    console.warn(`[Gmail] Push notifications unavailable for source ${source.id}: ${message}`);
    await mergeSyncCursor(source.id, { gmailWatchError: message }).catch(() => undefined);
    return "failed";
  }
}

/**
 * Job handler (google.gmail_watch_renew): renew the watch when it is within a day of expiring, then
 * reschedule itself. Ends when the source is gone, push is off, or the grant was revoked (the next
 * successful sync sets it up again).
 */
export async function handleGmailWatchRenew(payload: GmailWatchRenewPayload): Promise<void> {
  const config = gmailPushConfig();
  if (!payload?.sourceId || !config) return;
  const source = await prisma.source.findUnique({ where: { id: payload.sourceId } });
  if (!source || source.type !== "gmail") return;

  let watch = readGmailWatch(source.syncCursor);
  if (!watch || watch.topic !== config.topic || watch.expiration - Date.now() < GMAIL_WATCH_RENEW_BEFORE_MS) {
    try {
      const auth = await authorizedGoogleClient(source, PRODUCT);
      const gmail = google.gmail({ version: "v1", auth });
      const mailbox = watch?.emailAddress ?? (await googleCall(PRODUCT, () => gmail.users.getProfile({ userId: "me" }))).data.emailAddress ?? "";
      if (!mailbox) return;
      watch = await renewGmailWatch(gmail, source.id, mailbox, config);
    } catch (err) {
      if (err instanceof GoogleReconnectError) return;
      throw err;
    }
  }
  const delay = Math.max(60_000, watch.expiration - GMAIL_WATCH_RENEW_BEFORE_MS - Date.now());
  throw new RescheduleJobError(delay, "Next Gmail watch renewal");
}

/**
 * Stop the mailbox's watch when the source is disconnected. Gmail keeps one watch per mailbox and
 * app, so it is left running while another Gmail source (another workspace) still watches the same
 * mailbox. Best effort: never throws.
 */
export async function stopGmailWatch(
  source: Pick<Source, "id" | "accessToken" | "refreshToken" | "syncCursor">
): Promise<"stopped" | "no_watch" | "shared" | "failed"> {
  const watch = readGmailWatch(source.syncCursor);
  if (!watch) return "no_watch";
  try {
    const others = await prisma.source.count({
      where: { type: "gmail", id: { not: source.id }, syncCursor: { path: ["gmailWatch", "emailAddress"], equals: watch.emailAddress } },
    });
    if (others > 0) return "shared";
    const auth = await authorizedGoogleClient(source, PRODUCT);
    await googleCall(PRODUCT, () => google.gmail({ version: "v1", auth }).users.stop({ userId: "me" }));
    return "stopped";
  } catch (err) {
    if (errorStatus(err) === 404) return "no_watch";
    console.warn(`[Gmail] Could not stop the watch of source ${source.id}: ${shortError(err)}`);
    return "failed";
  }
}

// ── Deliveries (POST /api/webhooks/gmail) ────────────────────────────────────

let googleJwks: JWTVerifyGetKey | null = null;
function defaultJwks(): JWTVerifyGetKey {
  googleJwks ??= createRemoteJWKSet(new URL(GOOGLE_JWKS_URL));
  return googleJwks;
}

/**
 * Verify a Pub/Sub push delivery: `Authorization: Bearer <OIDC token>` signed by Google (RS256, keys
 * from Google's JWKS), issuer accounts.google.com, audience = this endpoint (or GMAIL_PUBSUB_AUDIENCE),
 * not expired, and issued to the configured service account with a verified email. False when push is
 * not configured.
 */
export async function verifyGmailPushWebhook(
  authorization: string | null | undefined,
  options: { jwks?: JWTVerifyGetKey; config?: GmailPushConfig | null; now?: Date } = {}
): Promise<boolean> {
  const config = options.config === undefined ? gmailPushConfig() : options.config;
  if (!config) return false;
  const match = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(authorization?.trim() ?? "");
  if (!match || match[1].length > 4096) return false;
  try {
    const { payload } = await jwtVerify(match[1], options.jwks ?? defaultJwks(), {
      issuer: GOOGLE_ISSUERS,
      audience: config.audience,
      algorithms: ["RS256"],
      clockTolerance: 30,
      ...(options.now ? { currentDate: options.now } : {}),
    });
    const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
    return email === config.serviceAccount && payload.email_verified === true;
  } catch {
    return false;
  }
}

export interface GmailPushMessage {
  emailAddress: string;
  historyId: string;
}

/** The Gmail notification inside a Pub/Sub push body: message.data = base64(JSON { emailAddress, historyId }). */
export function parseGmailPushMessage(body: unknown): GmailPushMessage | null {
  const data = (body as { message?: { data?: unknown } } | null)?.message?.data;
  if (typeof data !== "string" || data.length > 4096) return null;
  try {
    const decoded = JSON.parse(Buffer.from(data, "base64").toString("utf8")) as { emailAddress?: unknown; historyId?: unknown };
    const emailAddress = typeof decoded.emailAddress === "string" ? decoded.emailAddress.trim().toLowerCase() : "";
    const historyId = typeof decoded.historyId === "number" || typeof decoded.historyId === "string" ? String(decoded.historyId) : "";
    if (!emailAddress.includes("@") || emailAddress.length > 320 || !/^\d{1,20}$/.test(historyId)) return null;
    return { emailAddress, historyId };
  } catch {
    return null;
  }
}

export interface GmailSyncHint {
  provider: "gmail";
  historyId: string;
}

export function readGmailHint(value: unknown): GmailSyncHint | null {
  const v = value as Partial<GmailSyncHint> | null;
  return v && v.provider === "gmail" && typeof v.historyId === "string" && /^\d{1,20}$/.test(v.historyId) ? (v as GmailSyncHint) : null;
}

/** Queue a hinted, debounced sync for every Gmail source watching this mailbox. Returns how many. */
export async function queueGmailPushSync(message: GmailPushMessage): Promise<number> {
  const sources = await prisma.source.findMany({
    where: { type: "gmail", syncCursor: { path: ["gmailWatch", "emailAddress"], equals: message.emailAddress } },
    select: { id: true, workspaceId: true },
    take: 20,
  });
  for (const source of sources) {
    await enqueueSourceSync(source, "webhook", {
      runAt: new Date(Date.now() + GMAIL_PUSH_DEBOUNCE_MS),
      hint: { provider: "gmail", historyId: message.historyId } satisfies GmailSyncHint,
    });
  }
  return sources.length;
}
