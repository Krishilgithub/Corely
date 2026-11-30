/**
 * Linear API access for one source, with OAuth token refresh (CON-10).
 *
 * Linear OAuth apps issue expiring access tokens (about 24 h) plus a refresh token
 * (https://linear.app/developers/oauth-2-0-authentication#refresh-tokens). We store both encrypted
 * (Source.accessToken / refreshToken) with Source.tokenExpiry, refresh 5 minutes before expiry and
 * once more on a 401, and persist the new pair at once (refresh tokens rotate: the old one stops
 * working). Sources connected before refresh tokens existed have a long-lived token and no expiry;
 * a 401 for them, or a refused refresh, means the person must reconnect.
 *
 * Rate limits (https://linear.app/developers/rate-limiting): HTTP 429, or 400 with a RATELIMITED
 * GraphQL error. Both become HttpError(429) with the reset time from `X-RateLimit-*-Reset` (ms epoch).
 */
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { HttpError, withRetry } from "@/lib/retry";

export const LINEAR_API = "https://api.linear.app/graphql";
export const LINEAR_TOKEN_URL = "https://api.linear.app/oauth/token";
export const RECONNECT_MESSAGE = "Linear access was revoked or has expired. Reconnect Linear from Sources.";
/** Refresh this long before the access token expires. */
const REFRESH_MARGIN_MS = 5 * 60_000;

/** The token is no longer usable and cannot be refreshed: the person has to reconnect. */
export class LinearAuthError extends Error {
  constructor(message = RECONNECT_MESSAGE) {
    super(message);
    this.name = "LinearAuthError";
  }
}

export interface LinearTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
}

export interface LinearDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Source columns for a token response (encrypted). Keeps the old refresh token if none came back. */
export function tokenColumns(token: LinearTokenResponse, now = Date.now()) {
  return {
    accessToken: encrypt(token.access_token),
    ...(token.refresh_token ? { refreshToken: encrypt(token.refresh_token) } : {}),
    tokenExpiry: token.expires_in ? new Date(now + token.expires_in * 1000) : null,
  };
}

function oauthApp(): { clientId: string; clientSecret: string } {
  const clientId = process.env.LINEAR_CLIENT_ID;
  const clientSecret = process.env.LINEAR_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error("Linear is not configured: set LINEAR_CLIENT_ID and LINEAR_CLIENT_SECRET");
  return { clientId, clientSecret };
}

/** POST to Linear's token endpoint (authorization_code or refresh_token grant). */
export async function requestLinearToken(params: Record<string, string>, deps: LinearDeps = {}): Promise<LinearTokenResponse> {
  const { clientId, clientSecret } = oauthApp();
  const doFetch = deps.fetch ?? fetch;
  const res = await withRetry(
    async () => {
      const r = await doFetch(LINEAR_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ...params, client_id: clientId, client_secret: clientSecret }).toString(),
      });
      if (r.status === 429 || r.status >= 500) throw new HttpError(`Linear token endpoint HTTP ${r.status}`, r.status);
      return r;
    },
    { retries: 2, sleep: deps.sleep }
  );
  const body = (await res.json().catch(() => ({}))) as Partial<LinearTokenResponse> & { error?: string };
  if (!res.ok || !body.access_token) {
    // invalid_grant: the refresh token was revoked or already used.
    if (res.status === 400 || res.status === 401) throw new LinearAuthError();
    throw new Error(`Linear token request failed (HTTP ${res.status}${body.error ? `, ${body.error}` : ""})`);
  }
  return body as LinearTokenResponse;
}

interface SourceTokens {
  id: string;
  accessToken: string | null;
  refreshToken: string | null;
  tokenExpiry: Date | null;
}

/**
 * Exchanges the stored refresh token and saves the result. If another process refreshed first
 * (the stored refresh token changed under us), uses what it saved instead.
 */
export async function refreshLinearToken(sourceId: string, deps: LinearDeps = {}): Promise<string> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, accessToken: true, refreshToken: true, tokenExpiry: true },
  });
  if (!source) throw new Error(`Source ${sourceId} not found`);
  if (!source.refreshToken) throw new LinearAuthError();

  const token = await requestLinearToken({ grant_type: "refresh_token", refresh_token: decrypt(source.refreshToken) }, deps);
  const now = (deps.now ?? Date.now)();
  const saved = await prisma.source.updateMany({
    where: { id: source.id, refreshToken: source.refreshToken },
    data: tokenColumns(token, now),
  });
  if (saved.count === 0) {
    const latest = await prisma.source.findUnique({ where: { id: source.id }, select: { accessToken: true } });
    if (latest?.accessToken) return decrypt(latest.accessToken);
  }
  return token.access_token;
}

async function currentToken(source: SourceTokens, deps: LinearDeps): Promise<string> {
  if (!source.accessToken) throw new LinearAuthError("This Linear source has no access token. Reconnect Linear from Sources.");
  const now = (deps.now ?? Date.now)();
  if (source.refreshToken && source.tokenExpiry && source.tokenExpiry.getTime() - REFRESH_MARGIN_MS <= now) {
    return refreshLinearToken(source.id, deps);
  }
  return decrypt(source.accessToken);
}

function rateLimitWait(res: Response, now: number): number | null {
  const retryAfter = res.headers.get("retry-after");
  if (retryAfter && /^\d+$/.test(retryAfter)) return Number(retryAfter) * 1000;
  const resets = ["x-ratelimit-requests-reset", "x-ratelimit-complexity-reset", "x-ratelimit-endpoint-requests-reset"]
    .map(h => Number(res.headers.get(h)))
    .filter(n => Number.isFinite(n) && n > 0);
  if (resets.length === 0) return null;
  return Math.max(1000, Math.max(...resets) - now);
}

export interface LinearClient {
  query<T>(query: string, variables?: Record<string, unknown>): Promise<T>;
}

type GraphqlBody<T> = { data?: T; errors?: Array<{ message?: string; extensions?: { code?: string; type?: string } }> };

/** A GraphQL client for this source that refreshes the token when needed. */
export async function linearClientForSource(sourceId: string, deps: LinearDeps = {}): Promise<LinearClient> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, accessToken: true, refreshToken: true, tokenExpiry: true },
  });
  if (!source) throw new Error(`Source ${sourceId} not found`);
  let token = await currentToken(source, deps);
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;

  const send = <T>(query: string, variables: Record<string, unknown> | undefined) =>
    withRetry(
      async () => {
        const res = await doFetch(LINEAR_API, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ query, variables: variables ?? {} }),
        });
        const body = (await res.json().catch(() => ({}))) as GraphqlBody<T>;
        const rateLimited = res.status === 429 || (body.errors ?? []).some(e => e.extensions?.code === "RATELIMITED");
        if (rateLimited) throw new HttpError("Linear rate limit", 429, rateLimitWait(res, now()));
        if (res.status >= 500) throw new HttpError(`Linear API HTTP ${res.status}`, res.status);
        const authFailed =
          res.status === 401 || (body.errors ?? []).some(e => e.extensions?.code === "AUTHENTICATION_ERROR" || e.extensions?.type === "authentication error");
        if (authFailed) throw new HttpError("Linear authentication failed", 401);
        if (!res.ok) throw new HttpError(`Linear API HTTP ${res.status}`, res.status);
        if (body.errors?.length) throw new Error(`Linear GraphQL error: ${body.errors[0]?.message ?? "unknown"}`);
        return body.data as T;
      },
      { retries: 4, sleep: deps.sleep }
    );

  return {
    async query<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
      try {
        return await send<T>(query, variables);
      } catch (err) {
        if (!(err instanceof HttpError) || err.status !== 401) throw err;
        // Expired early or revoked: one refresh, then give up with a reconnect message.
        if (!source.refreshToken) throw new LinearAuthError();
        token = await refreshLinearToken(source.id, deps);
        source.refreshToken = (await prisma.source.findUnique({ where: { id: source.id }, select: { refreshToken: true } }))?.refreshToken ?? null;
        try {
          return await send<T>(query, variables);
        } catch (again) {
          if (again instanceof HttpError && again.status === 401) throw new LinearAuthError();
          throw again;
        }
      }
    },
  };
}
