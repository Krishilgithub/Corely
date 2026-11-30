/**
 * HubSpot API access for one source, with OAuth token refresh (CON-19).
 *
 * OAuth (https://developers.hubspot.com/docs/api/oauth-quickstart-guide): access tokens live 30 minutes;
 * the refresh token does not expire until the app is uninstalled. Both are stored encrypted
 * (Source.accessToken / refreshToken, Source.tokenExpiry). We refresh 5 minutes before expiry and once
 * more on a 401, and persist whatever comes back (if HubSpot ever rotates the refresh token, the new
 * one is kept). A refused refresh means the app was uninstalled or access revoked: reconnect.
 *
 * Rate limits: 429 with Retry-After (or the 10-second/secondly windows): retried with backoff by
 * withRetry. The CRM search endpoint allows about 5 requests per second per account.
 */
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { HttpError, parseRetryAfter, retryPolicyFor, withRetry } from "@/lib/retry";

export const HUBSPOT_PROVIDER = "hubspot";
export const HUBSPOT_API = "https://api.hubapi.com";
export const HUBSPOT_AUTHORIZE_URL = "https://app.hubspot.com/oauth/authorize";
export const HUBSPOT_TOKEN_URL = `${HUBSPOT_API}/oauth/v1/token`;
export const HUBSPOT_RECONNECT_MESSAGE = "HubSpot access was revoked or has expired. Reconnect HubSpot from Sources.";

/** Scopes the connector needs to read (the install fails without them). */
export const HUBSPOT_READ_SCOPES = [
  "oauth",
  "crm.objects.companies.read",
  "crm.objects.contacts.read",
  "crm.objects.deals.read",
  "crm.objects.owners.read",
];
/**
 * Scopes asked for but not required: `tickets` (Service Hub objects) and `sales-email-read` (bodies of
 * one-to-one emails). Accounts without them still install; the connector skips what was not granted.
 */
export const HUBSPOT_OPTIONAL_SCOPES = ["tickets", "sales-email-read"];

const REFRESH_MARGIN_MS = 5 * 60_000;
/** HubSpot's secondly limit: wait at least this long after a 429 without Retry-After. */
const DEFAULT_RATE_LIMIT_WAIT_MS = 1_100;

export class HubSpotAuthError extends Error {
  constructor(message = HUBSPOT_RECONNECT_MESSAGE) {
    super(message);
    this.name = "HubSpotAuthError";
  }
}

export interface HubSpotTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
}

/** GET /oauth/v1/access-tokens/:token */
export interface HubSpotTokenInfo {
  user?: string;
  user_id?: number;
  hub_id: number;
  hub_domain?: string;
  scopes?: string[];
  app_id?: number;
  expires_in?: number;
}

export interface HubSpotDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export function hubspotOAuthApp(): { clientId: string; clientSecret: string } {
  const clientId = process.env.HUBSPOT_CLIENT_ID;
  const clientSecret = process.env.HUBSPOT_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error("HubSpot is not configured: set HUBSPOT_CLIENT_ID and HUBSPOT_CLIENT_SECRET");
  return { clientId, clientSecret };
}

/** Source columns for a token response (encrypted). Keeps the stored refresh token if none came back. */
export function hubspotTokenColumns(token: HubSpotTokenResponse, now = Date.now()) {
  return {
    accessToken: encrypt(token.access_token),
    ...(token.refresh_token ? { refreshToken: encrypt(token.refresh_token) } : {}),
    tokenExpiry: token.expires_in ? new Date(now + token.expires_in * 1000) : null,
  };
}

/** POST to HubSpot's token endpoint (authorization_code or refresh_token grant). */
export async function requestHubSpotToken(params: Record<string, string>, deps: HubSpotDeps = {}): Promise<HubSpotTokenResponse> {
  const { clientId, clientSecret } = hubspotOAuthApp();
  const doFetch = deps.fetch ?? fetch;
  const res = await withRetry(
    async () => {
      const r = await doFetch(HUBSPOT_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({ ...params, client_id: clientId, client_secret: clientSecret }).toString(),
      });
      if (r.status === 429 || r.status >= 500) throw new HttpError(`HubSpot token endpoint HTTP ${r.status}`, r.status);
      return r;
    },
    { retries: 2, sleep: deps.sleep }
  );
  const body = (await res.json().catch(() => ({}))) as Partial<HubSpotTokenResponse> & { status?: string; message?: string };
  if (!res.ok || !body.access_token) {
    // BAD_REFRESH_TOKEN / BAD_AUTH_CODE: uninstalled, revoked or already used.
    if (res.status === 400 || res.status === 401 || res.status === 403) throw new HubSpotAuthError();
    throw new Error(`HubSpot token request failed (HTTP ${res.status})`);
  }
  return body as HubSpotTokenResponse;
}

/** Who and which portal a token belongs to, and the scopes it carries. */
export async function hubspotTokenInfo(accessToken: string, deps: HubSpotDeps = {}): Promise<HubSpotTokenInfo> {
  const doFetch = deps.fetch ?? fetch;
  const res = await withRetry(
    async () => {
      const r = await doFetch(`${HUBSPOT_API}/oauth/v1/access-tokens/${encodeURIComponent(accessToken)}`, { headers: { Accept: "application/json" } });
      if (r.status === 429 || r.status >= 500) throw new HttpError(`HubSpot token info HTTP ${r.status}`, r.status);
      return r;
    },
    { retries: 2, sleep: deps.sleep }
  );
  const body = (await res.json().catch(() => ({}))) as Partial<HubSpotTokenInfo>;
  if (!res.ok || typeof body.hub_id !== "number") throw new Error(`HubSpot token info failed (HTTP ${res.status})`);
  return body as HubSpotTokenInfo;
}

/** Granted scopes stored on the source (config.scopes). */
export function hubspotGrantedScopes(config: unknown): string[] {
  const scopes = (config as { scopes?: unknown } | null)?.scopes;
  return Array.isArray(scopes) ? scopes.filter((s): s is string => typeof s === "string") : [];
}

interface SourceTokens {
  id: string;
  accessToken: string | null;
  refreshToken: string | null;
  tokenExpiry: Date | null;
}

/**
 * Exchanges the stored refresh token and saves the result. If another process refreshed first (the
 * stored refresh token or expiry changed under us), uses what it saved instead.
 */
export async function refreshHubSpotToken(sourceId: string, deps: HubSpotDeps = {}): Promise<string> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, accessToken: true, refreshToken: true, tokenExpiry: true },
  });
  if (!source) throw new Error(`Source ${sourceId} not found`);
  if (!source.refreshToken) throw new HubSpotAuthError();

  const token = await requestHubSpotToken({ grant_type: "refresh_token", refresh_token: decrypt(source.refreshToken) }, deps);
  const now = (deps.now ?? Date.now)();
  const saved = await prisma.source.updateMany({
    where: { id: source.id, refreshToken: source.refreshToken, accessToken: source.accessToken },
    data: hubspotTokenColumns(token, now),
  });
  if (saved.count === 0) {
    const latest = await prisma.source.findUnique({ where: { id: source.id }, select: { accessToken: true } });
    if (latest?.accessToken) return decrypt(latest.accessToken);
  }
  return token.access_token;
}

async function currentToken(source: SourceTokens, deps: HubSpotDeps): Promise<string> {
  if (!source.accessToken) throw new HubSpotAuthError("This HubSpot source has no access token. Reconnect HubSpot from Sources.");
  const now = (deps.now ?? Date.now)();
  if (source.refreshToken && source.tokenExpiry && source.tokenExpiry.getTime() - REFRESH_MARGIN_MS <= now) {
    return refreshHubSpotToken(source.id, deps);
  }
  return decrypt(source.accessToken);
}

/** A HubSpot API error with HubSpot's category (MISSING_SCOPES, OBJECT_NOT_FOUND…) when it sent one. */
export class HubSpotApiError extends HttpError {
  readonly category: string | null;
  constructor(message: string, status: number, category: string | null, retryAfter: number | null = null) {
    super(message, status, retryAfter);
    this.name = "HubSpotApiError";
    this.category = category;
  }
}

export type HubSpotMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface HubSpotClient {
  /** `path` starts with "/" (e.g. "/crm/v3/objects/deals/search"). Returns the parsed JSON body. */
  request<T>(method: HubSpotMethod, path: string, body?: unknown): Promise<T>;
}

/** A client for this source that refreshes the token when needed. */
export async function hubspotClientForSource(sourceId: string, deps: HubSpotDeps = {}): Promise<HubSpotClient> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, accessToken: true, refreshToken: true, tokenExpiry: true },
  });
  if (!source) throw new Error(`Source ${sourceId} not found`);
  let token = await currentToken(source, deps);
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;

  const send = <T>(method: HubSpotMethod, path: string, body: unknown) =>
    withRetry(
      async () => {
        const res = await doFetch(`${HUBSPOT_API}${path}`, {
          method,
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        if (res.status === 204) return {} as T;
        const parsed = (await res.json().catch(() => ({}))) as T & { message?: string; category?: string };
        if (res.status === 429) {
          const wait = parseRetryAfter(res.headers.get("retry-after"), now()) ?? DEFAULT_RATE_LIMIT_WAIT_MS;
          throw new HubSpotApiError("HubSpot rate limit", 429, "RATE_LIMITS", wait);
        }
        // 207 = batch read with some missing ids: the caller reads `results`.
        if (!res.ok && res.status !== 207) {
          const category = typeof parsed?.category === "string" ? parsed.category : null;
          const message = typeof parsed?.message === "string" ? parsed.message.slice(0, 300) : `HTTP ${res.status}`;
          throw new HubSpotApiError(`HubSpot API ${res.status}${category ? ` ${category}` : ""}: ${message}`, res.status, category);
        }
        return parsed as T;
      },
      // Creating a note or task is retried only on 429/503; search and batch/read POSTs are reads.
      { retries: 4, sleep: deps.sleep, isRetryable: retryPolicyFor(method, { readOnly: /\/(search|batch\/read)$/.test(path) }) }
    );

  return {
    async request<T>(method: HubSpotMethod, path: string, body?: unknown): Promise<T> {
      try {
        return await send<T>(method, path, body);
      } catch (err) {
        if (!(err instanceof HttpError) || err.status !== 401) throw err;
        // Expired early or revoked: one refresh, then give up with a reconnect message.
        if (!source.refreshToken) throw new HubSpotAuthError();
        token = await refreshHubSpotToken(source.id, deps);
        try {
          return await send<T>(method, path, body);
        } catch (again) {
          if (again instanceof HttpError && again.status === 401) throw new HubSpotAuthError();
          throw again;
        }
      }
    },
  };
}
