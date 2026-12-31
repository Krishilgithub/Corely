/**
 * Atlassian Cloud API access for Jira and Confluence sources (OAuth 2.0 3LO, CON-10, CON-19).
 *
 * One Atlassian OAuth app serves both products. A person connects Jira or Confluence separately
 * (each asks only for that product's scopes); the callback (app/api/sources/atlassian/callback)
 * stores, per Atlassian site the grant covers, a Source with:
 *   accessToken / refreshToken / tokenExpiry   encrypted (lib/crypto), access tokens live 1 hour
 *   config.cloudId, siteUrl, siteName          the site, from /oauth/token/accessible-resources
 *   config.atlassianGrantId                    sources created by the same consent share one token pair
 *   config.atlassianAccountId                  who connected (also an ExternalIdentity "atlassian")
 *
 * Refresh tokens ROTATE (https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/#use-a-refresh-token-to-get-another-access-token-and-refresh-token-pair):
 * every refresh returns a new refresh token and the old one stops working after a short reuse window.
 * The new pair is saved at once, compare-and-set on the old refresh token so two workers refreshing
 * together cannot overwrite a newer pair with an older one, and copied to every source of the same
 * grant (same consent, several sites) so none of them is left holding a dead refresh token.
 *
 * Calls go to https://api.atlassian.com/ex/{jira|confluence}/{cloudId}/…, retried on 429/5xx with
 * Retry-After (lib/retry). A 401 refreshes once; a second 401 or a refused refresh means reconnect.
 */
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { HttpError, parseRetryAfter, retryPolicyFor, withRetry } from "@/lib/retry";

export const ATLASSIAN_AUTHORIZE_URL = "https://auth.atlassian.com/authorize";
export const ATLASSIAN_TOKEN_URL = "https://auth.atlassian.com/oauth/token";
export const ATLASSIAN_API = "https://api.atlassian.com";
export const ATLASSIAN_RESOURCES_URL = `${ATLASSIAN_API}/oauth/token/accessible-resources`;
export const ATLASSIAN_ME_URL = `${ATLASSIAN_API}/me`;
/** ExternalIdentity / DocumentAccess provider: one Atlassian account id works across Jira and Confluence. */
export const ATLASSIAN_PROVIDER = "atlassian";
/** OAuth state provider: both products share the one callback. */
export const ATLASSIAN_OAUTH_PROVIDER = "atlassian";
export const ATLASSIAN_CALLBACK_PATH = "/api/sources/atlassian/callback";

export type AtlassianProduct = "jira" | "confluence";
export const ATLASSIAN_PRODUCTS: AtlassianProduct[] = ["jira", "confluence"];

/** Scopes every connection needs: refresh tokens and the /me profile (account id + email). */
export const ATLASSIAN_BASE_SCOPES = ["offline_access", "read:me"];

/**
 * Jira read scopes (classic). read:jira-user covers user/permission search and group members for
 * ACLs; manage:jira-webhook lets the connector register its dynamic webhooks.
 */
export const JIRA_READ_SCOPES = ["read:jira-work", "read:jira-user", "manage:jira-webhook"];

/**
 * Confluence read scopes (granular: the v2 API only accepts granular scopes; the v1 CQL search,
 * restriction and group endpoints Noviant still needs accept them too).
 */
export const CONFLUENCE_READ_SCOPES = [
  "read:content-details:confluence",
  "read:page:confluence",
  "read:blogpost:confluence",
  "read:comment:confluence",
  "read:attachment:confluence",
  "read:space:confluence",
  "read:space.permission:confluence",
  "read:user:confluence",
  "read:group:confluence",
  "search:confluence",
];

export const RECONNECT_MESSAGE = "Atlassian access was revoked or has expired. Reconnect it from Sources.";
const REFRESH_MARGIN_MS = 5 * 60_000;
/** After losing a refresh race, how often and how long to wait for the winner's saved pair. */
const RACE_POLLS = 4;
const RACE_POLL_MS = 250;

export class AtlassianAuthError extends Error {
  constructor(message = RECONNECT_MESSAGE) {
    super(message);
    this.name = "AtlassianAuthError";
  }
}

export interface AtlassianDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface AtlassianTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
}

export interface AtlassianSite {
  /** cloudId */
  id: string;
  url: string;
  name: string;
  scopes: string[];
}

export function isAtlassianProduct(value: unknown): value is AtlassianProduct {
  return value === "jira" || value === "confluence";
}

export function oauthApp(): { clientId: string; clientSecret: string } {
  const clientId = process.env.ATLASSIAN_CLIENT_ID?.trim();
  const clientSecret = process.env.ATLASSIAN_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) throw new Error("Atlassian is not configured: set ATLASSIAN_CLIENT_ID and ATLASSIAN_CLIENT_SECRET");
  return { clientId, clientSecret };
}

/** The consent URL. `audience` and `prompt=consent` are required by Atlassian's 3LO flow. */
export function atlassianAuthorizeUrl(input: { clientId: string; redirectUri: string; scopes: string[]; state: string }): string {
  const url = new URL(ATLASSIAN_AUTHORIZE_URL);
  url.searchParams.set("audience", "api.atlassian.com");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("scope", [...new Set(input.scopes)].join(" "));
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("prompt", "consent");
  return url.toString();
}

/** Source columns for a token response, encrypted. Keeps the old refresh token if none came back. */
export function tokenColumns(token: AtlassianTokenResponse, now = Date.now()) {
  return {
    accessToken: encrypt(token.access_token),
    ...(token.refresh_token ? { refreshToken: encrypt(token.refresh_token) } : {}),
    tokenExpiry: token.expires_in ? new Date(now + token.expires_in * 1000) : null,
  };
}

/** POST to Atlassian's token endpoint (authorization_code or refresh_token grant). JSON body. */
export async function requestAtlassianToken(params: Record<string, string>, deps: AtlassianDeps = {}): Promise<AtlassianTokenResponse> {
  const { clientId, clientSecret } = oauthApp();
  const doFetch = deps.fetch ?? fetch;
  const res = await withRetry(
    async () => {
      const r = await doFetch(ATLASSIAN_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ ...params, client_id: clientId, client_secret: clientSecret }),
      });
      if (r.status === 429 || r.status >= 500) throw new HttpError(`Atlassian token endpoint HTTP ${r.status}`, r.status, parseRetryAfter(r.headers.get("retry-after")));
      return r;
    },
    { retries: 2, sleep: deps.sleep }
  );
  const body = (await res.json().catch(() => ({}))) as Partial<AtlassianTokenResponse> & { error?: string };
  if (!res.ok || !body.access_token) {
    // invalid_grant (403) / unauthorized_client: the refresh token was revoked, expired or already rotated.
    if (res.status === 400 || res.status === 401 || res.status === 403) throw new AtlassianAuthError();
    throw new Error(`Atlassian token request failed (HTTP ${res.status}${body.error ? `, ${body.error}` : ""})`);
  }
  return body as AtlassianTokenResponse;
}

async function getJson<T>(url: string, accessToken: string, deps: AtlassianDeps): Promise<T> {
  const doFetch = deps.fetch ?? fetch;
  const res = await withRetry(
    async () => {
      const r = await doFetch(url, { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } });
      if (r.status === 429 || r.status >= 500) throw new HttpError(`Atlassian HTTP ${r.status}`, r.status, parseRetryAfter(r.headers.get("retry-after")));
      return r;
    },
    { retries: 3, sleep: deps.sleep }
  );
  if (res.status === 401) throw new AtlassianAuthError();
  if (!res.ok) throw new HttpError(`Atlassian HTTP ${res.status}`, res.status);
  return (await res.json()) as T;
}

/** Sites (cloud ids) this grant can reach, with the scopes granted on each. */
export async function fetchAccessibleResources(accessToken: string, deps: AtlassianDeps = {}): Promise<AtlassianSite[]> {
  const list = await getJson<Array<Partial<AtlassianSite>>>(ATLASSIAN_RESOURCES_URL, accessToken, deps);
  const out = new Map<string, AtlassianSite>();
  for (const r of Array.isArray(list) ? list : []) {
    if (!r.id || !r.url) continue;
    const prev = out.get(r.id);
    const scopes = [...new Set([...(prev?.scopes ?? []), ...(r.scopes ?? [])])];
    out.set(r.id, { id: r.id, url: r.url.replace(/\/+$/, ""), name: r.name || prev?.name || r.url, scopes });
  }
  return [...out.values()];
}

/** Sites whose granted scopes cover this product. */
export function sitesForProduct(sites: AtlassianSite[], product: AtlassianProduct): AtlassianSite[] {
  return sites.filter(s => s.scopes.some(scope => scope.includes(product)));
}

export interface AtlassianMe {
  account_id: string;
  email?: string | null;
  name?: string | null;
}

export async function fetchAtlassianMe(accessToken: string, deps: AtlassianDeps = {}): Promise<AtlassianMe> {
  const me = await getJson<AtlassianMe>(ATLASSIAN_ME_URL, accessToken, deps);
  if (!me?.account_id) throw new Error("Atlassian profile has no account id");
  return me;
}

// ── Per-source client ────────────────────────────────────────────────────────

export interface AtlassianSourceConfig {
  cloudId?: string;
  siteUrl?: string;
  siteName?: string;
  atlassianGrantId?: string;
  atlassianAccountId?: string;
  scope?: string;
  [key: string]: unknown;
}

export function readAtlassianConfig(config: unknown): AtlassianSourceConfig {
  return config && typeof config === "object" && !Array.isArray(config) ? (config as AtlassianSourceConfig) : {};
}

interface SourceTokens {
  id: string;
  workspaceId: string;
  userId: string;
  type: string;
  accessToken: string | null;
  refreshToken: string | null;
  tokenExpiry: Date | null;
  config: unknown;
}

const TOKEN_SELECT = { id: true, workspaceId: true, userId: true, type: true, accessToken: true, refreshToken: true, tokenExpiry: true, config: true } as const;

/**
 * Exchanges the stored refresh token and saves the rotated pair (compare-and-set). If another
 * process rotated first, returns what it saved. Copies the pair to the other sources of the grant.
 */
export async function refreshAtlassianToken(sourceId: string, deps: AtlassianDeps = {}): Promise<string> {
  const source = await prisma.source.findUnique({ where: { id: sourceId }, select: TOKEN_SELECT });
  if (!source) throw new Error(`Source ${sourceId} not found`);
  if (!source.refreshToken) throw new AtlassianAuthError();

  let token: AtlassianTokenResponse;
  try {
    token = await requestAtlassianToken({ grant_type: "refresh_token", refresh_token: decrypt(source.refreshToken) }, deps);
  } catch (err) {
    // Lost a race: someone else rotated the token a moment ago and ours is no longer valid. The
    // winner may not have saved its pair yet, so look a few times before asking for a reconnect.
    if (err instanceof AtlassianAuthError) {
      const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
      for (let attempt = 0; attempt < RACE_POLLS; attempt++) {
        const latest = await prisma.source.findUnique({ where: { id: source.id }, select: { accessToken: true, refreshToken: true } });
        if (latest?.accessToken && latest.refreshToken && latest.refreshToken !== source.refreshToken) return decrypt(latest.accessToken);
        if (attempt < RACE_POLLS - 1) await sleep(RACE_POLL_MS);
      }
    }
    throw err;
  }
  const now = (deps.now ?? Date.now)();
  const columns = tokenColumns(token, now);
  const saved = await prisma.source.updateMany({ where: { id: source.id, refreshToken: source.refreshToken }, data: columns });
  if (saved.count === 0) {
    const latest = await prisma.source.findUnique({ where: { id: source.id }, select: { accessToken: true } });
    if (latest?.accessToken) return decrypt(latest.accessToken);
  }
  const grantId = readAtlassianConfig(source.config).atlassianGrantId;
  if (grantId) {
    await prisma.source.updateMany({
      where: {
        workspaceId: source.workspaceId,
        userId: source.userId,
        type: source.type,
        id: { not: source.id },
        config: { path: ["atlassianGrantId"], equals: grantId },
      },
      data: columns,
    });
  }
  return token.access_token;
}

async function currentToken(source: SourceTokens, deps: AtlassianDeps): Promise<string> {
  if (!source.accessToken) throw new AtlassianAuthError("This Atlassian source has no access token. Reconnect it from Sources.");
  const now = (deps.now ?? Date.now)();
  if (source.refreshToken && source.tokenExpiry && source.tokenExpiry.getTime() - REFRESH_MARGIN_MS <= now) {
    return refreshAtlassianToken(source.id, deps);
  }
  return decrypt(source.accessToken);
}

export type QueryValue = string | number | boolean | null | undefined | Array<string | number>;

export interface AtlassianRequest {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  query?: Record<string, QueryValue>;
  body?: unknown;
  /** Return null instead of throwing on 404 (deleted or no longer visible). */
  allow404?: boolean;
}

export interface AtlassianClient {
  sourceId: string;
  product: AtlassianProduct;
  cloudId: string;
  /** https://<site>.atlassian.net, for browser links. */
  siteUrl: string;
  /** https://api.atlassian.com/ex/<product>/<cloudId> */
  apiBase: string;
  json<T>(path: string, init?: AtlassianRequest): Promise<T>;
  /** Like json() but returns null on 404. */
  jsonOrNull<T>(path: string, init?: AtlassianRequest): Promise<T | null>;
  /** A raw (authenticated) response, e.g. an attachment download. Throws on errors. */
  raw(path: string, init?: AtlassianRequest): Promise<Response>;
}

export function buildUrl(base: string, path: string, query?: Record<string, QueryValue>): string {
  const url = new URL(/^https?:\/\//.test(path) ? path : `${base}${path.startsWith("/") ? "" : "/"}${path}`);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) for (const item of v) url.searchParams.append(k, String(item));
    else url.searchParams.set(k, String(v));
  }
  return url.toString();
}

/** The provider's own error text (Jira: errorMessages/errors, Confluence: message), never tokens. */
export function atlassianErrorText(body: unknown): string | null {
  const b = body as { errorMessages?: unknown; errors?: unknown; message?: unknown } | null;
  if (!b || typeof b !== "object") return null;
  const parts: string[] = [];
  if (Array.isArray(b.errorMessages)) parts.push(...b.errorMessages.filter((m): m is string => typeof m === "string"));
  if (b.errors && typeof b.errors === "object" && !Array.isArray(b.errors)) {
    for (const [k, v] of Object.entries(b.errors as Record<string, unknown>)) if (typeof v === "string") parts.push(`${k}: ${v}`);
  }
  if (Array.isArray(b.errors)) {
    for (const e of b.errors as Array<{ message?: unknown; title?: unknown }>) {
      const m = typeof e?.message === "string" ? e.message : typeof e?.title === "string" ? e.title : null;
      if (m) parts.push(m);
    }
  }
  if (typeof b.message === "string") parts.push(b.message);
  const text = parts.join("; ").trim();
  return text ? text.slice(0, 300) : null;
}

/** A client for one source's product and site, refreshing the token when needed. */
export async function atlassianClientForSource(sourceId: string, deps: AtlassianDeps = {}): Promise<AtlassianClient> {
  const source = await prisma.source.findUnique({ where: { id: sourceId }, select: TOKEN_SELECT });
  if (!source) throw new Error(`Source ${sourceId} not found`);
  if (!isAtlassianProduct(source.type)) throw new Error(`Source ${sourceId} is not a Jira or Confluence source`);
  const config = readAtlassianConfig(source.config);
  if (!config.cloudId) throw new AtlassianAuthError("This Atlassian source has no site. Reconnect it from Sources.");
  const product = source.type;
  const apiBase = `${ATLASSIAN_API}/ex/${product}/${config.cloudId}`;
  let token = await currentToken(source, deps);
  const doFetch = deps.fetch ?? fetch;

  const send = (path: string, init: AtlassianRequest, asJson: boolean) =>
    withRetry(
      async () => {
        const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: asJson ? "application/json" : "*/*" };
        if (init.body !== undefined) headers["Content-Type"] = "application/json";
        const res = await doFetch(buildUrl(apiBase, path, init.query), {
          method: init.method ?? "GET",
          headers,
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
          redirect: "follow",
        });
        if (res.status === 429 || res.status >= 500) {
          await res.body?.cancel().catch(() => undefined);
          throw new HttpError(`Atlassian API HTTP ${res.status}`, res.status, parseRetryAfter(res.headers.get("retry-after")));
        }
        return res;
      },
      // A POST that creates an issue or comment is retried only on 429/503; searches are reads.
      { retries: 4, sleep: deps.sleep, isRetryable: retryPolicyFor(init.method, { readOnly: /\/search(\/|$|\?)/.test(path) }) }
    );

  const call = async (path: string, init: AtlassianRequest, asJson: boolean): Promise<Response | null> => {
    let res = await send(path, init, asJson);
    if (res.status === 401) {
      await res.body?.cancel().catch(() => undefined);
      if (!source.refreshToken) throw new AtlassianAuthError();
      token = await refreshAtlassianToken(source.id, deps);
      source.refreshToken = (await prisma.source.findUnique({ where: { id: source.id }, select: { refreshToken: true } }))?.refreshToken ?? null;
      res = await send(path, init, asJson);
      if (res.status === 401) throw new AtlassianAuthError();
    }
    if (res.status === 404 && init.allow404) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      const detail = atlassianErrorText(body);
      throw new HttpError(`Atlassian API HTTP ${res.status}${detail ? `: ${detail}` : ""}`, res.status);
    }
    return res;
  };

  const client: AtlassianClient = {
    sourceId: source.id,
    product,
    cloudId: config.cloudId,
    siteUrl: (config.siteUrl ?? "").replace(/\/+$/, ""),
    apiBase,
    async json<T>(path: string, init: AtlassianRequest = {}) {
      const res = await call(path, init, true);
      if (!res) return null as T;
      if (res.status === 204) return {} as T;
      const text = await res.text();
      return (text ? JSON.parse(text) : {}) as T;
    },
    async jsonOrNull<T>(path: string, init: AtlassianRequest = {}) {
      return client.json<T | null>(path, { ...init, allow404: true });
    },
    async raw(path: string, init: AtlassianRequest = {}) {
      const res = await call(path, init, false);
      if (!res) throw new HttpError("Atlassian API HTTP 404", 404);
      return res;
    },
  };
  return client;
}

/** Time-boxed syncs stop with their cursors saved and continue in a follow-up job. */
export class OutOfTime extends Error {
  constructor() {
    super("Sync time budget used up");
    this.name = "OutOfTime";
  }
}

/**
 * Format a cursor for JQL/CQL. Both languages take minute-precision dates in the CONNECTING USER's
 * time zone. With a known zone we format in it (5-minute overlap); without one we format in UTC and
 * step back 15 hours, wider than any UTC offset, so nothing is missed (unchanged items are skipped).
 */
export function queryDate(iso: string | undefined, timeZone?: string | null): string {
  if (!iso) return "1970/01/01 00:00";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "1970/01/01 00:00";
  let zone = "UTC";
  let margin = 15 * 3600_000;
  if (timeZone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone });
      zone = timeZone;
      margin = 5 * 60_000;
    } catch {
      /* unknown zone: keep the wide UTC margin */
    }
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(Math.max(0, at - margin)))
      .map(p => [p.type, p.value])
  );
  return `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`;
}
