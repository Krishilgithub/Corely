/**
 * Zendesk Support / Help Center API access for one source.
 *
 * OAuth is per Zendesk account: the authorize and token endpoints live on the customer's own
 * subdomain (https://{subdomain}.zendesk.com/oauth/...). Noviant's OAuth client must be a *global*
 * OAuth client (approved by Zendesk) to work for every account; for a single account an OAuth client
 * created in that account's Admin Center works too. Tokens are stored encrypted (Source.accessToken).
 * Zendesk tokens do not expire unless the client asks for expiring ones; if a refresh token and an
 * expiry ever come back, they are stored and refreshed like Linear's.
 *
 * Every request goes to https://{subdomain}.zendesk.com only: the subdomain is validated, and
 * pagination links from responses must point at the same host (no SSRF through `next_page`).
 * Rate limits: 429 with Retry-After (the incremental export allows 10 requests a minute).
 */
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { HttpError, parseRetryAfter, retryPolicyFor, withRetry } from "@/lib/retry";

export const ZENDESK_PROVIDER = "zendesk";
/** read: tickets, users, Help Center. write: comments/tickets (actions) and the sync webhook + trigger. */
export const ZENDESK_SCOPES = ["read", "write"];
export const ZENDESK_RECONNECT = "Zendesk access was revoked or has expired. Reconnect Zendesk from Sources.";
const REFRESH_MARGIN_MS = 5 * 60_000;
const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export class ZendeskAuthError extends Error {
  constructor(message = ZENDESK_RECONNECT) {
    super(message);
    this.name = "ZendeskAuthError";
  }
}

export interface ZendeskDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** "acme", "acme.zendesk.com" or "https://acme.zendesk.com/agent" → "acme". null when invalid. */
export function normalizeZendeskSubdomain(raw: string | null | undefined): string | null {
  let value = (raw ?? "").trim().toLowerCase();
  if (!value) return null;
  value = value.replace(/^https?:\/\//, "").split(/[/?#]/)[0];
  if (value.endsWith(".zendesk.com")) value = value.slice(0, -".zendesk.com".length);
  return SUBDOMAIN_RE.test(value) ? value : null;
}

export function zendeskBase(subdomain: string): string {
  const sub = normalizeZendeskSubdomain(subdomain);
  if (!sub) throw new Error("Invalid Zendesk subdomain");
  return `https://${sub}.zendesk.com`;
}

export function zendeskOAuthApp(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.ZENDESK_CLIENT_ID?.trim();
  const clientSecret = process.env.ZENDESK_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export interface ZendeskTokenResponse {
  access_token: string;
  token_type?: string;
  scope?: string;
  refresh_token?: string;
  expires_in?: number;
}

export function zendeskTokenColumns(token: ZendeskTokenResponse, now = Date.now()) {
  return {
    accessToken: encrypt(token.access_token),
    refreshToken: token.refresh_token ? encrypt(token.refresh_token) : null,
    tokenExpiry: token.expires_in ? new Date(now + token.expires_in * 1000) : null,
  };
}

/** POST /oauth/tokens on the account's subdomain (authorization_code or refresh_token grant). */
export async function requestZendeskToken(subdomain: string, params: Record<string, string>, deps: ZendeskDeps = {}): Promise<ZendeskTokenResponse> {
  const app = zendeskOAuthApp();
  if (!app) throw new Error("Zendesk is not configured: set ZENDESK_CLIENT_ID and ZENDESK_CLIENT_SECRET");
  const doFetch = deps.fetch ?? fetch;
  const res = await withRetry(
    async () => {
      const r = await doFetch(`${zendeskBase(subdomain)}/oauth/tokens`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ ...params, client_id: app.clientId, client_secret: app.clientSecret }),
      });
      if (r.status === 429 || r.status >= 500) throw new HttpError(`Zendesk token endpoint HTTP ${r.status}`, r.status, parseRetryAfter(r.headers.get("retry-after")));
      return r;
    },
    { retries: 2, sleep: deps.sleep }
  );
  const body = (await res.json().catch(() => ({}))) as Partial<ZendeskTokenResponse> & { error?: string };
  if (!res.ok || !body.access_token) {
    if (res.status === 400 || res.status === 401) throw new ZendeskAuthError();
    throw new Error(`Zendesk token request failed (HTTP ${res.status}${body.error ? `, ${body.error}` : ""})`);
  }
  return body as ZendeskTokenResponse;
}

export interface ZendeskClient {
  base: string;
  subdomain: string;
  get<T>(pathOrUrl: string): Promise<T>;
  /** `idempotencyKey` is sent as Zendesk's Idempotency-Key header (honoured on ticket creation for 2 hours). */
  post<T>(path: string, body: unknown, opts?: { idempotencyKey?: string }): Promise<T>;
  put<T>(path: string, body: unknown): Promise<T>;
  /** DELETE (Zendesk answers 204 No Content). */
  delete(path: string): Promise<void>;
}

/** Build a client from a plain token (used by the callback before a source exists, and by tests). */
export function zendeskClient(subdomain: string, getToken: () => Promise<string>, deps: ZendeskDeps = {}, onUnauthorized?: () => Promise<string | null>): ZendeskClient {
  const base = zendeskBase(subdomain);
  const doFetch = deps.fetch ?? fetch;

  const resolve = (pathOrUrl: string): string => {
    if (/^https?:\/\//i.test(pathOrUrl)) {
      const url = new URL(pathOrUrl);
      if (url.origin !== base) throw new Error("Zendesk returned a link to another host; refusing to follow it.");
      return url.toString();
    }
    return `${base}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
  };

  const send = async <T>(method: string, pathOrUrl: string, body: unknown, token: string, idempotencyKey?: string): Promise<T> =>
    withRetry(
      async () => {
        const res = await doFetch(resolve(pathOrUrl), {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
            ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        if (res.status === 429 || res.status >= 500) {
          await res.body?.cancel().catch(() => undefined);
          throw new HttpError(`Zendesk API HTTP ${res.status}`, res.status, parseRetryAfter(res.headers.get("retry-after")));
        }
        const text = await res.text();
        const json = text ? (JSON.parse(text) as unknown) : {};
        if (!res.ok) {
          const err = json as { error?: unknown; description?: string; details?: unknown };
          const detail = typeof err.description === "string" ? err.description : typeof err.error === "string" ? err.error : "";
          throw new HttpError(`Zendesk API HTTP ${res.status}${detail ? `: ${detail}` : ""}`, res.status);
        }
        return json as T;
      },
      // Writes without a key retry only on 429/503 (Zendesk did not act); a 500 may have created the ticket.
      { retries: 4, sleep: deps.sleep, isRetryable: retryPolicyFor(method, { idempotencyKey: !!idempotencyKey }) }
    );

  const call = async <T>(method: string, pathOrUrl: string, body?: unknown, idempotencyKey?: string): Promise<T> => {
    let token = await getToken();
    try {
      return await send<T>(method, pathOrUrl, body, token, idempotencyKey);
    } catch (err) {
      if (!(err instanceof HttpError) || err.status !== 401) throw err;
      const refreshed = onUnauthorized ? await onUnauthorized() : null;
      if (!refreshed) throw new ZendeskAuthError();
      token = refreshed;
      try {
        return await send<T>(method, pathOrUrl, body, token, idempotencyKey);
      } catch (again) {
        if (again instanceof HttpError && again.status === 401) throw new ZendeskAuthError();
        throw again;
      }
    }
  };

  return {
    base,
    subdomain: base.slice("https://".length, -".zendesk.com".length),
    get: <T>(pathOrUrl: string) => call<T>("GET", pathOrUrl),
    post: <T>(path: string, body: unknown, opts?: { idempotencyKey?: string }) => call<T>("POST", path, body, opts?.idempotencyKey),
    put: <T>(path: string, body: unknown) => call<T>("PUT", path, body),
    delete: async (path: string) => {
      await call<unknown>("DELETE", path);
    },
  };
}

export function zendeskSubdomainOf(config: unknown): string | null {
  const sub = (config as { zendeskSubdomain?: unknown } | null)?.zendeskSubdomain;
  return typeof sub === "string" ? normalizeZendeskSubdomain(sub) : null;
}

/** A client for a stored source: decrypts the token and refreshes it when it can expire. */
export async function zendeskClientForSource(sourceId: string, deps: ZendeskDeps = {}): Promise<ZendeskClient> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, accessToken: true, refreshToken: true, tokenExpiry: true, config: true },
  });
  if (!source) throw new Error(`Source ${sourceId} not found`);
  const subdomain = zendeskSubdomainOf(source.config);
  if (!subdomain) throw new ZendeskAuthError("This Zendesk source has no account subdomain. Reconnect Zendesk from Sources.");
  if (!source.accessToken) throw new ZendeskAuthError("This Zendesk source has no access token. Reconnect Zendesk from Sources.");
  const now = deps.now ?? Date.now;

  let current: string | null = null;
  const refresh = async (): Promise<string | null> => {
    const row = await prisma.source.findUnique({ where: { id: source.id }, select: { refreshToken: true } });
    if (!row?.refreshToken) return null;
    const token = await requestZendeskToken(subdomain, { grant_type: "refresh_token", refresh_token: decrypt(row.refreshToken) }, deps);
    const columns = zendeskTokenColumns(token, now());
    await prisma.source.updateMany({
      where: { id: source.id },
      data: { accessToken: columns.accessToken, tokenExpiry: columns.tokenExpiry, ...(columns.refreshToken ? { refreshToken: columns.refreshToken } : {}) },
    });
    current = token.access_token;
    return current;
  };
  const getToken = async () => {
    if (current) return current;
    if (source.refreshToken && source.tokenExpiry && source.tokenExpiry.getTime() - REFRESH_MARGIN_MS <= now()) {
      const refreshed = await refresh();
      if (refreshed) return refreshed;
    }
    current = decrypt(source.accessToken!);
    return current;
  };
  return zendeskClient(subdomain, getToken, deps, refresh);
}
