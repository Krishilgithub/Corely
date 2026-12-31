/**
 * Shared Google plumbing for the Drive, Gmail and Calendar connectors and their OAuth routes:
 * the OAuth client (one Google Cloud OAuth app serves all three), authorised clients for a stored
 * source (refreshed tokens are saved back, encrypted), the retry policy for Google APIs, the
 * "Reconnect Google" error, and the ExternalIdentity upsert used to match restricted documents.
 */
import { google } from "googleapis";
import type { Source } from "@prisma/client";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { errorStatus, isTransientError, withRetry } from "@/lib/retry";

export type GoogleProduct = "Google Drive" | "Gmail" | "Google Calendar";

type OAuth2Client = InstanceType<typeof google.auth.OAuth2>;

/** Which env vars hold the OAuth app for a product. Gmail may use its own app (GMAIL_*), else GOOGLE_*. */
export function googleOAuthCredentials(product: GoogleProduct): { clientId: string; clientSecret: string } | null {
  const clientId = (product === "Gmail" ? process.env.GMAIL_CLIENT_ID : undefined) ?? process.env.GOOGLE_CLIENT_ID;
  const clientSecret = (product === "Gmail" ? process.env.GMAIL_CLIENT_SECRET : undefined) ?? process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function createGoogleOAuthClient(product: GoogleProduct, redirectUri?: string): OAuth2Client {
  const creds = googleOAuthCredentials(product);
  if (!creds) {
    throw new GoogleConfigError(
      `${product} is not configured on this server: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET${product === "Gmail" ? " (or GMAIL_CLIENT_ID/GMAIL_CLIENT_SECRET)" : ""}.`
    );
  }
  return new google.auth.OAuth2(creds.clientId, creds.clientSecret, redirectUri);
}

/** The server has no OAuth app for Google. Not retryable. */
export class GoogleConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GoogleConfigError";
  }
}

/** Google no longer accepts the stored grant: the user must reconnect. Not retryable. */
export class GoogleReconnectError extends Error {
  readonly product: GoogleProduct;
  constructor(product: GoogleProduct, detail?: string) {
    super(
      `Reconnect Google: Noviant's access to ${product} was revoked or has expired${detail ? ` (${detail})` : ""}. ` +
        `Open Sources and reconnect ${product} to resume syncing.`
    );
    this.name = "GoogleReconnectError";
    this.product = product;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/** The `reason` of a Google API error (rateLimitExceeded, notFound, exportSizeLimitExceeded…), if any. */
export function googleErrorReason(err: unknown): string | null {
  const data = record(record(record(err)?.response)?.data);
  const error = record(data?.error);
  const errors = Array.isArray(error?.errors) ? error!.errors : Array.isArray(record(err)?.errors) ? (record(err)!.errors as unknown[]) : [];
  const first = record(errors[0]);
  if (typeof first?.reason === "string") return first.reason;
  const details = Array.isArray(error?.details) ? error!.details : [];
  for (const d of details) {
    const reason = record(d)?.reason;
    if (typeof reason === "string") return reason;
  }
  return null;
}

/**
 * True when the error means the grant itself is gone: refresh failed with invalid_grant
 * (revoked, password change, 7-day expiry of an unverified "Testing" app), 401 after a refresh,
 * or the token lacks the scopes the connector needs.
 */
export function isGoogleAuthError(err: unknown): boolean {
  const e = record(err);
  const data = record(record(e?.response)?.data);
  const oauthError = typeof data?.error === "string" ? data.error : null;
  if (oauthError === "invalid_grant" || oauthError === "unauthorized_client") return true;
  const message = err instanceof Error ? err.message : "";
  if (/invalid_grant|Token has been expired or revoked|No refresh token is set/i.test(message)) return true;
  const reason = googleErrorReason(err);
  // 401 means the token is bad, except for push channels on an unverified domain (push.webhookUrlUnauthorized).
  if (errorStatus(err) === 401) return !(reason?.startsWith("push.") || /webhook/i.test(message));
  return reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT" || (reason === "insufficientPermissions" && /scope/i.test(message));
}

const RATE_LIMIT_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "RATE_LIMIT_EXCEEDED", "quotaExceeded"]);

/** Google signals some rate limits with 403 + reason instead of 429. */
export function isRetryableGoogleError(err: unknown): boolean {
  if (isTransientError(err)) return true;
  if (errorStatus(err) !== 403) return false;
  const reason = googleErrorReason(err);
  return reason !== null && RATE_LIMIT_REASONS.has(reason);
}

/**
 * Call a Google API with the shared retry policy (429/5xx/403-rate-limit, Retry-After honoured).
 * Lost grants become GoogleReconnectError so the run ends with a clear "Reconnect Google" error.
 */
export async function googleCall<T>(product: GoogleProduct, fn: () => Promise<T>): Promise<T> {
  try {
    return await withRetry(() => fn(), { retries: 4, isRetryable: err => isRetryableGoogleError(err) && !isGoogleAuthError(err) });
  } catch (err) {
    if (err instanceof GoogleReconnectError) throw err;
    if (isGoogleAuthError(err)) throw new GoogleReconnectError(product);
    throw err;
  }
}

/**
 * An OAuth client for a stored source, with a fresh access token. Tokens Google refreshes during
 * the run are saved back to the source (encrypted). Throws GoogleReconnectError if the grant is gone.
 */
export async function authorizedGoogleClient(
  source: Pick<Source, "id" | "accessToken" | "refreshToken">,
  product: GoogleProduct
): Promise<OAuth2Client> {
  if (!source.refreshToken) throw new GoogleReconnectError(product, "no refresh token is stored");
  const client = createGoogleOAuthClient(product);

  let refreshToken: string;
  let accessToken: string | undefined;
  try {
    refreshToken = decrypt(source.refreshToken);
    accessToken = source.accessToken ? decrypt(source.accessToken) : undefined;
  } catch {
    throw new GoogleReconnectError(product, "the stored token could not be decrypted");
  }
  client.setCredentials({ refresh_token: refreshToken, access_token: accessToken });

  client.on("tokens", tokens => {
    const data: { accessToken?: string; tokenExpiry?: Date; refreshToken?: string } = {};
    if (tokens.access_token) data.accessToken = encrypt(tokens.access_token);
    if (tokens.expiry_date) data.tokenExpiry = new Date(tokens.expiry_date);
    if (tokens.refresh_token) data.refreshToken = encrypt(tokens.refresh_token);
    if (Object.keys(data).length === 0) return;
    prisma.source
      .update({ where: { id: source.id }, data })
      .catch(err => console.warn(`[Google] Could not save refreshed token for source ${source.id}:`, err instanceof Error ? err.message : err));
  });

  await googleCall(product, () => client.getAccessToken());
  return client;
}

/** The Google account behind a token: stable account id and email. */
export async function fetchGoogleAccount(auth: OAuth2Client): Promise<{ id: string | null; email: string | null; name: string | null }> {
  const res = await google.oauth2({ version: "v2", auth }).userinfo.get();
  return {
    id: res.data.id ?? null,
    email: res.data.email ? res.data.email.toLowerCase() : null,
    name: res.data.name ?? null,
  };
}

/**
 * Record that this Noviant user is this Google account (how restricted documents are matched to
 * Noviant users). An identity already claimed by another Noviant user is left alone, never reassigned.
 */
export async function upsertGoogleIdentity(userId: string, account: { id: string | null; email: string | null }): Promise<void> {
  if (!account.id) return;
  const existing = await prisma.externalIdentity.findUnique({
    where: { provider_externalId: { provider: "google", externalId: account.id } },
    select: { id: true, userId: true, email: true },
  });
  if (!existing) {
    await prisma.externalIdentity.create({ data: { userId, provider: "google", externalId: account.id, email: account.email } });
    return;
  }
  if (existing.userId !== userId) {
    console.warn("[Google] This Google account is already linked to another Noviant user; identity not changed.");
    return;
  }
  if (account.email && existing.email !== account.email) {
    await prisma.externalIdentity.update({ where: { id: existing.id }, data: { email: account.email } });
  }
}

/** Run `fn` over `items` with at most `limit` in flight. Results keep input order. */
export async function mapPool<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Merge keys into Source.syncCursor without clobbering keys other writers own (e.g. driveChannel). */
export async function mergeSyncCursor(sourceId: string, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
  const current = await prisma.source.findUnique({ where: { id: sourceId }, select: { syncCursor: true } });
  const base = record(current?.syncCursor) ?? {};
  const next: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete next[k];
    else next[k] = v;
  }
  await prisma.source.update({ where: { id: sourceId }, data: { syncCursor: next as object } });
  return next;
}

/** A provider error worth naming in a skip reason, without tokens or bodies. */
export function shortError(err: unknown): string {
  const status = errorStatus(err);
  const reason = googleErrorReason(err);
  const message = err instanceof Error ? err.message : String(err);
  return [status ? `HTTP ${status}` : null, reason, message.slice(0, 160)].filter(Boolean).join(" · ");
}
