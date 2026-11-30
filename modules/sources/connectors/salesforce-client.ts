/**
 * Salesforce API access for one source: OAuth 2.0 web server flow with PKCE, token refresh and the
 * org's instance URL (CON-19).
 *
 * OAuth (https://help.salesforce.com/s/articleView?id=sf.remoteaccess_oauth_web_server_flow.htm):
 *  - authorize at `<login host>/services/oauth2/authorize` with code_challenge (S256); the verifier is
 *    kept encrypted in the single-use OAuth state row and sent with the code exchange.
 *  - the token response carries `instance_url` (the org's API host) and `id` (identity URL). Its
 *    `signature` = base64(HMAC-SHA256(client secret, id + issued_at)) is checked, and both URLs must be
 *    https on a Salesforce domain before we call them.
 *  - Salesforce access tokens have no expires_in (they live as long as the org's session timeout), so
 *    we refresh on a 401 INVALID_SESSION_ID and persist the new token, the instance URL (it can move)
 *    and a new refresh token if the org rotates them.
 *
 * Limits: REQUEST_LIMIT_EXCEEDED (403) means the org's daily API allowance is spent — not retried.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { safeEqual } from "@/lib/webhooks/verify";
import { HttpError, parseRetryAfter, retryPolicyFor, withRetry } from "@/lib/retry";

export const SALESFORCE_PROVIDER = "salesforce";
export const SALESFORCE_PRODUCTION_LOGIN = "https://login.salesforce.com";
export const SALESFORCE_SANDBOX_LOGIN = "https://test.salesforce.com";
/** `api` covers reading and writing records through the REST API; `refresh_token` keeps access offline. */
export const SALESFORCE_SCOPES = ["api", "refresh_token"];
export const SALESFORCE_RECONNECT_MESSAGE = "Salesforce access was revoked or has expired. Reconnect Salesforce from Sources.";

export function salesforceApiVersion(): string {
  const v = process.env.SALESFORCE_API_VERSION?.trim();
  return v && /^v\d{2,3}\.0$/.test(v) ? v : "v62.0";
}

export class SalesforceAuthError extends Error {
  constructor(message = SALESFORCE_RECONNECT_MESSAGE) {
    super(message);
    this.name = "SalesforceAuthError";
  }
}

/** A Salesforce REST error with its errorCode (INVALID_FIELD, NOT_FOUND, REQUEST_LIMIT_EXCEEDED…). */
export class SalesforceApiError extends HttpError {
  readonly errorCode: string | null;
  constructor(message: string, status: number, errorCode: string | null, retryAfter: number | null = null) {
    super(message, status, retryAfter);
    this.name = "SalesforceApiError";
    this.errorCode = errorCode;
  }
}

export interface SalesforceDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

// ── Hosts ────────────────────────────────────────────────────────────────────

const SALESFORCE_DOMAINS = [
  "salesforce.com",
  "force.com",
  "cloudforce.com",
  "database.com",
  "salesforce.mil",
  "sfcrmproducts.cn",
  "salesforce-setup.com",
];

/** https URL on a Salesforce-operated domain (instance, My Domain, login or identity hosts). */
export function isSalesforceUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return false;
  const host = url.hostname.toLowerCase();
  return SALESFORCE_DOMAINS.some(d => host === d || host.endsWith(`.${d}`));
}

/** The origin (no path) of a Salesforce URL, or null when it is not one. */
export function salesforceOrigin(value: string | null | undefined): string | null {
  return isSalesforceUrl(value) ? new URL(value!).origin : null;
}

/** Login host for a connect request: production, sandbox, or SALESFORCE_LOGIN_URL (e.g. a My Domain). */
export function salesforceLoginUrl(environment: string | null | undefined): string {
  if (environment === "sandbox") return SALESFORCE_SANDBOX_LOGIN;
  const configured = salesforceOrigin(process.env.SALESFORCE_LOGIN_URL?.trim());
  return configured ?? SALESFORCE_PRODUCTION_LOGIN;
}

// ── PKCE ─────────────────────────────────────────────────────────────────────

export function newPkceVerifier(): string {
  return randomBytes(48).toString("base64url"); // 64 chars, within RFC 7636's 43–128
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

// ── Tokens ───────────────────────────────────────────────────────────────────

export interface SalesforceTokenResponse {
  access_token: string;
  refresh_token?: string;
  instance_url: string;
  id: string;
  issued_at: string;
  signature: string;
  scope?: string;
  token_type?: string;
}

export function salesforceOAuthApp(): { clientId: string; clientSecret: string } {
  const clientId = process.env.SALESFORCE_CLIENT_ID;
  const clientSecret = process.env.SALESFORCE_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error("Salesforce is not configured: set SALESFORCE_CLIENT_ID and SALESFORCE_CLIENT_SECRET");
  return { clientId, clientSecret };
}

/** Salesforce signs `id + issued_at` with the consumer secret so a tampered response is detectable. */
export function verifySalesforceTokenSignature(token: Pick<SalesforceTokenResponse, "id" | "issued_at" | "signature">, clientSecret: string): boolean {
  if (!token.id || !token.issued_at || !token.signature) return false;
  const expected = createHmac("sha256", clientSecret).update(`${token.id}${token.issued_at}`).digest("base64");
  return safeEqual(token.signature, expected);
}

/** POST to `<loginUrl>/services/oauth2/token` (authorization_code with code_verifier, or refresh_token). */
export async function requestSalesforceToken(loginUrl: string, params: Record<string, string>, deps: SalesforceDeps = {}): Promise<SalesforceTokenResponse> {
  const origin = salesforceOrigin(loginUrl);
  if (!origin) throw new Error("Salesforce login URL is not a Salesforce https URL");
  const { clientId, clientSecret } = salesforceOAuthApp();
  const doFetch = deps.fetch ?? fetch;
  const res = await withRetry(
    async () => {
      const r = await doFetch(`${origin}/services/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({ ...params, client_id: clientId, client_secret: clientSecret }).toString(),
      });
      if (r.status === 429 || r.status >= 500) throw new HttpError(`Salesforce token endpoint HTTP ${r.status}`, r.status);
      return r;
    },
    { retries: 2, sleep: deps.sleep }
  );
  const body = (await res.json().catch(() => ({}))) as Partial<SalesforceTokenResponse> & { error?: string };
  if (!res.ok || !body.access_token) {
    // invalid_grant: revoked, expired (refresh token policy) or a used/expired code.
    if (res.status === 400 || res.status === 401) throw new SalesforceAuthError();
    throw new Error(`Salesforce token request failed (HTTP ${res.status}${body.error ? `, ${body.error}` : ""})`);
  }
  if (!verifySalesforceTokenSignature(body as SalesforceTokenResponse, clientSecret)) {
    throw new Error("Salesforce token response signature did not verify");
  }
  if (!isSalesforceUrl(body.instance_url) || !isSalesforceUrl(body.id)) {
    throw new Error("Salesforce returned an instance or identity URL outside Salesforce domains");
  }
  return body as SalesforceTokenResponse;
}

export interface SalesforceIdentity {
  user_id: string;
  organization_id: string;
  email?: string | null;
  username?: string | null;
  display_name?: string | null;
}

/** GET the identity URL from the token response: who connected, and which org. */
export async function salesforceIdentity(token: Pick<SalesforceTokenResponse, "id" | "access_token">, deps: SalesforceDeps = {}): Promise<SalesforceIdentity> {
  if (!isSalesforceUrl(token.id)) throw new Error("Salesforce identity URL is not a Salesforce https URL");
  const doFetch = deps.fetch ?? fetch;
  const res = await withRetry(
    async () => {
      const r = await doFetch(token.id, { headers: { Accept: "application/json", Authorization: `Bearer ${token.access_token}` } });
      if (r.status === 429 || r.status >= 500) throw new HttpError(`Salesforce identity HTTP ${r.status}`, r.status);
      return r;
    },
    { retries: 2, sleep: deps.sleep }
  );
  const body = (await res.json().catch(() => ({}))) as Partial<SalesforceIdentity>;
  if (!res.ok || !body.user_id || !body.organization_id) throw new Error(`Salesforce identity request failed (HTTP ${res.status})`);
  return body as SalesforceIdentity;
}

/** The principal id for a Salesforce user: org id + user id (sandboxes copy user ids from production). */
export const salesforceUserKey = (orgId: string, userId: string) => `${orgId}:${userId}`;

export interface SalesforceSourceConfig {
  instanceUrl?: string;
  loginUrl?: string;
  salesforceOrgId?: string;
  salesforceOrgName?: string;
  salesforceUserId?: string;
  [key: string]: unknown;
}

/**
 * Exchanges the stored refresh token and saves the new access token and instance URL (and a rotated
 * refresh token, if the org issues one). If another process refreshed first, uses what it saved.
 */
export async function refreshSalesforceToken(sourceId: string, deps: SalesforceDeps = {}): Promise<{ accessToken: string; instanceUrl: string }> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, accessToken: true, refreshToken: true, config: true },
  });
  if (!source) throw new Error(`Source ${sourceId} not found`);
  if (!source.refreshToken) throw new SalesforceAuthError();
  const config = (source.config ?? {}) as SalesforceSourceConfig;
  const loginUrl = salesforceOrigin(config.loginUrl) ?? SALESFORCE_PRODUCTION_LOGIN;

  const token = await requestSalesforceToken(loginUrl, { grant_type: "refresh_token", refresh_token: decrypt(source.refreshToken) }, deps);
  const instanceUrl = new URL(token.instance_url).origin;
  const saved = await prisma.source.updateMany({
    where: { id: source.id, accessToken: source.accessToken },
    data: {
      accessToken: encrypt(token.access_token),
      ...(token.refresh_token ? { refreshToken: encrypt(token.refresh_token) } : {}),
      tokenExpiry: null,
      config: { ...config, instanceUrl },
    },
  });
  if (saved.count === 0) {
    const latest = await prisma.source.findUnique({ where: { id: source.id }, select: { accessToken: true, config: true } });
    const latestInstance = salesforceOrigin((latest?.config as SalesforceSourceConfig | null)?.instanceUrl);
    if (latest?.accessToken && latestInstance) return { accessToken: decrypt(latest.accessToken), instanceUrl: latestInstance };
  }
  return { accessToken: token.access_token, instanceUrl };
}

// ── REST client ──────────────────────────────────────────────────────────────

export interface QueryResult<T> {
  totalSize: number;
  done: boolean;
  records: T[];
  nextRecordsUrl?: string;
}

export interface SalesforceClient {
  instanceUrl(): string;
  /** `path` relative to the instance, starting with "/" (e.g. "/services/data/v62.0/sobjects"). */
  request<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown, headers?: Record<string, string>): Promise<T>;
  /** Raw text body (ContentNote content). */
  text(path: string): Promise<string>;
  query<T>(soql: string, batchSize?: number): Promise<QueryResult<T>>;
  queryMore<T>(nextRecordsUrl: string, batchSize?: number): Promise<QueryResult<T>>;
  /** `/services/data/<version>` */
  base: string;
}

type SfError = Array<{ errorCode?: string; message?: string }> | { error?: string; error_description?: string };

function readError(body: unknown): { code: string | null; message: string } {
  if (Array.isArray(body) && body[0]) return { code: body[0].errorCode ?? null, message: String(body[0].message ?? "").slice(0, 300) };
  const b = body as { error?: string; error_description?: string } | null;
  return { code: b?.error ?? null, message: String(b?.error_description ?? "").slice(0, 300) };
}

/** A REST client for this source that refreshes the token (and instance URL) when needed. */
export async function salesforceClientForSource(sourceId: string, deps: SalesforceDeps = {}): Promise<SalesforceClient> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, accessToken: true, refreshToken: true, config: true },
  });
  if (!source) throw new Error(`Source ${sourceId} not found`);
  if (!source.accessToken) throw new SalesforceAuthError("This Salesforce source has no access token. Reconnect Salesforce from Sources.");
  let instance = salesforceOrigin((source.config as SalesforceSourceConfig | null)?.instanceUrl);
  if (!instance) throw new SalesforceAuthError("This Salesforce source has no valid instance URL. Reconnect Salesforce from Sources.");
  let token = decrypt(source.accessToken);
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const base = `/services/data/${salesforceApiVersion()}`;

  const send = <T>(method: string, path: string, body: unknown, headers: Record<string, string> | undefined, asText: boolean) =>
    withRetry(
      async () => {
        if (!path.startsWith("/")) throw new Error("Salesforce paths must be relative to the instance");
        const res = await doFetch(`${instance}${path}`, {
          method,
          headers: {
            Accept: asText ? "*/*" : "application/json",
            Authorization: `Bearer ${token}`,
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
            ...(headers ?? {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        if (res.status === 204) return (asText ? "" : {}) as T;
        if (res.ok && asText) return (await res.text()) as T;
        const parsed = (await res.json().catch(() => ({}))) as T | SfError;
        if (res.ok) return parsed as T;
        const { code, message } = readError(parsed);
        if (res.status === 403 && code === "REQUEST_LIMIT_EXCEEDED") {
          // The org's daily API allowance: retrying now cannot help.
          throw new SalesforceApiError("Salesforce API request limit reached for today; syncing resumes when the org's allowance resets.", 403, code);
        }
        if (res.status === 429 || res.status === 503) {
          throw new SalesforceApiError(`Salesforce HTTP ${res.status}`, res.status, code, parseRetryAfter(res.headers.get("retry-after"), now()));
        }
        throw new SalesforceApiError(`Salesforce API ${res.status}${code ? ` ${code}` : ""}${message ? `: ${message}` : ""}`, res.status, code);
      },
      // Creating a record is retried only on 429/503 (Salesforce did not act).
      { retries: 4, sleep: deps.sleep, isRetryable: retryPolicyFor(method) }
    );

  const call = async <T>(method: string, path: string, body?: unknown, headers?: Record<string, string>, asText = false): Promise<T> => {
    try {
      return await send<T>(method, path, body, headers, asText);
    } catch (err) {
      if (!(err instanceof HttpError) || err.status !== 401) throw err;
      if (!source.refreshToken) throw new SalesforceAuthError();
      const refreshed = await refreshSalesforceToken(source.id, deps);
      token = refreshed.accessToken;
      instance = refreshed.instanceUrl;
      try {
        return await send<T>(method, path, body, headers, asText);
      } catch (again) {
        if (again instanceof HttpError && again.status === 401) throw new SalesforceAuthError();
        throw again;
      }
    }
  };

  const batchHeader = (size?: number) => (size ? { "Sforce-Query-Options": `batchSize=${Math.max(200, Math.min(2000, size))}` } : undefined);

  return {
    base,
    instanceUrl: () => instance!,
    request: (method, path, body, headers) => call(method, path, body, headers),
    text: path => call<string>("GET", path, undefined, undefined, true),
    query: (soql, batchSize) => call("GET", `${base}/query?q=${encodeURIComponent(soql)}`, undefined, batchHeader(batchSize)),
    queryMore: (nextRecordsUrl, batchSize) => {
      if (!nextRecordsUrl.startsWith("/services/data/")) throw new Error("Unexpected Salesforce nextRecordsUrl");
      return call("GET", nextRecordsUrl, undefined, batchHeader(batchSize));
    },
  };
}
