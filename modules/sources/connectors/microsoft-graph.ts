/**
 * Shared Microsoft 365 plumbing (CON-19): one Microsoft Entra app (MICROSOFT_CLIENT_ID/SECRET) serves
 * Outlook mail, OneDrive/SharePoint, Teams and Outlook Calendar.
 *
 *  - OAuth: Microsoft identity platform v2, authorization code + PKCE, `offline_access` for a refresh
 *    token. Multi-tenant: people sign in through MICROSOFT_AUTH_TENANT (default "organizations"); the
 *    user's own tenant id (`tid`) is stored on the source and later refreshes go to that tenant.
 *    Microsoft rotates refresh tokens, so each refresh saves the new one (encrypted).
 *  - GraphClient: fetch-based client for https://graph.microsoft.com/v1.0 with the shared retry policy
 *    (lib/retry withRetry: 429/5xx, Retry-After honoured), one token refresh on 401, @odata.nextLink
 *    paging, delta paging (@odata.deltaLink) and JSON $batch (20 requests per call).
 *  - Errors: MicrosoftReconnectError (grant gone), MicrosoftConfigError (no app on this server),
 *    MicrosoftAdminConsentError (a tenant admin must approve Noviant), GraphError (anything else).
 */
import { createHash, randomBytes } from "node:crypto";
import type { Prisma, Source } from "@prisma/client";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { HttpError, isTransientError, parseRetryAfter, withRetry } from "@/lib/retry";
import { normalizeEmail } from "@/lib/document-access";

export const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
export const LOGIN_BASE = "https://login.microsoftonline.com";
/** ExternalIdentity provider for Entra users. The Teams bot (lib/bots/teams) uses the same name. */
export const MICROSOFT_PROVIDER = "microsoft";

export type MicrosoftProduct = "outlook" | "onedrive" | "teams" | "calendar";
export type MicrosoftSourceType = "microsoft_outlook" | "microsoft_onedrive" | "microsoft_teams" | "microsoft_calendar";

export interface MicrosoftProductInfo {
  product: MicrosoftProduct;
  type: MicrosoftSourceType;
  /** Name shown in errors and source names. */
  label: string;
  /** Delegated Graph scopes the connector needs to read. All must be granted. */
  readScopes: string[];
  /** Delegated scopes for the write actions (lib/actions/providers/microsoft.ts). */
  writeScopes: string[];
  /** Scopes that only a tenant admin can grant. */
  adminScopes: string[];
}

/** Sign-in and refresh token; asked for every product. */
export const BASE_SCOPES = ["openid", "profile", "email", "offline_access", "User.Read"];

export const MICROSOFT_PRODUCTS: Record<MicrosoftProduct, MicrosoftProductInfo> = {
  outlook: {
    product: "outlook",
    type: "microsoft_outlook",
    label: "Outlook",
    readScopes: ["Mail.Read"],
    writeScopes: ["Mail.Send"],
    adminScopes: [],
  },
  calendar: {
    product: "calendar",
    type: "microsoft_calendar",
    label: "Outlook Calendar",
    // Calendars.ReadWrite also covers reading; it is what outlook.create_event needs.
    readScopes: ["Calendars.ReadWrite"],
    writeScopes: [],
    adminScopes: [],
  },
  onedrive: {
    product: "onedrive",
    type: "microsoft_onedrive",
    label: "OneDrive & SharePoint",
    readScopes: ["Files.Read.All", "Sites.Read.All"],
    writeScopes: [],
    adminScopes: [],
  },
  teams: {
    product: "teams",
    type: "microsoft_teams",
    label: "Microsoft Teams",
    readScopes: [
      "Team.ReadBasic.All",
      "Channel.ReadBasic.All",
      "ChannelMessage.Read.All",
      "ChannelMember.Read.All",
      "TeamMember.Read.All",
      "Chat.Read",
    ],
    writeScopes: ["ChannelMessage.Send"],
    adminScopes: ["ChannelMessage.Read.All", "ChannelMember.Read.All", "TeamMember.Read.All"],
  },
};

/** Optional: expand Entra groups on shared files into their members (needs admin consent). */
export function groupExpansionEnabled(): boolean {
  return process.env.MICROSOFT_EXPAND_GROUPS === "true";
}

export function productScopes(product: MicrosoftProduct): string[] {
  const info = MICROSOFT_PRODUCTS[product];
  const extra = product === "onedrive" && groupExpansionEnabled() ? ["GroupMember.Read.All"] : [];
  return [...new Set([...BASE_SCOPES, ...info.readScopes, ...info.writeScopes, ...extra])];
}

export function isMicrosoftProduct(value: unknown): value is MicrosoftProduct {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(MICROSOFT_PRODUCTS, value);
}

export function productOfType(type: string): MicrosoftProduct | null {
  const found = Object.values(MICROSOFT_PRODUCTS).find(p => p.type === type);
  return found ? found.product : null;
}

export const MICROSOFT_SOURCE_TYPES: MicrosoftSourceType[] = Object.values(MICROSOFT_PRODUCTS).map(p => p.type);

/** Lower-cased short scope names ("https://graph.microsoft.com/Mail.Read" → "mail.read"). */
export function normalizeScopes(raw: string | string[] | null | undefined): string[] {
  const list = Array.isArray(raw) ? raw : (raw ?? "").split(/\s+/);
  return [...new Set(list.map(s => s.trim().replace(/^https:\/\/graph\.microsoft\.com\//i, "").toLowerCase()).filter(Boolean))];
}

export function hasAllScopes(granted: string | string[] | null | undefined, required: string[]): boolean {
  const set = new Set(normalizeScopes(granted));
  return required.every(s => set.has(s.toLowerCase()));
}

export function missingScopes(granted: string | string[] | null | undefined, required: string[]): string[] {
  const set = new Set(normalizeScopes(granted));
  return required.filter(s => !set.has(s.toLowerCase()));
}

// ── Errors ────────────────────────────────────────────────────────────────────

export class MicrosoftConfigError extends Error {
  constructor(message = "Microsoft 365 is not configured on this server: set MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET.") {
    super(message);
    this.name = "MicrosoftConfigError";
  }
}

/** Microsoft no longer accepts the stored grant: the person must reconnect. Not retryable. */
export class MicrosoftReconnectError extends Error {
  constructor(label: string, detail?: string) {
    super(
      `Reconnect Microsoft 365: Noviant's access to ${label} was revoked or has expired${detail ? ` (${detail})` : ""}. ` +
        `Open Sources and reconnect ${label} to resume syncing.`
    );
    this.name = "MicrosoftReconnectError";
  }
}

export const ADMIN_CONSENT_MESSAGE =
  "Ask your Microsoft 365 admin to approve Noviant: reading Teams channel messages needs permissions " +
  "(ChannelMessage.Read.All, ChannelMember.Read.All, TeamMember.Read.All) that only a tenant admin can grant. " +
  "After they approve it (Microsoft Entra admin center → Enterprise applications → Noviant → Permissions → Grant admin consent), reconnect Teams.";

/** The tenant has not granted the admin-only permissions this needs. */
export class MicrosoftAdminConsentError extends Error {
  constructor(message = ADMIN_CONSENT_MESSAGE) {
    super(message);
    this.name = "MicrosoftAdminConsentError";
  }
}

/** A Graph call that failed (after retries for transient errors). */
export class GraphError extends HttpError {
  readonly code: string | null;
  constructor(status: number, code: string | null, message: string, retryAfterMs: number | null = null) {
    super(`Microsoft Graph ${status}${code ? ` ${code}` : ""}: ${message}`.slice(0, 400), status, retryAfterMs);
    this.name = "GraphError";
    this.code = code;
  }
}

/** The stored delta link expired or is invalid: run a full listing instead. */
export class DeltaExpiredError extends Error {
  constructor() {
    super("Delta token expired");
    this.name = "DeltaExpiredError";
  }
}

export function isDeltaExpired(err: unknown): boolean {
  if (!(err instanceof GraphError)) return false;
  if (err.status === 410) return true;
  return /resyncRequired|syncState(NotFound|Invalid)|SyncStateNotFound|InvalidSyncToken|invalid delta token/i.test(`${err.code ?? ""} ${err.message}`);
}

/** Graph refused for missing permissions (403) — typically an admin-consent scope. */
export function isForbidden(err: unknown): boolean {
  return err instanceof GraphError && err.status === 403;
}

export function isNotFound(err: unknown): boolean {
  return err instanceof GraphError && err.status === 404;
}

/** A provider error worth naming in a skip reason, without tokens or bodies. */
export function shortError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/Bearer\s+\S+/gi, "Bearer ***").slice(0, 200);
}

// ── OAuth (authorization code + PKCE) ─────────────────────────────────────────

export function microsoftCredentials(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.MICROSOFT_CLIENT_ID;
  const clientSecret = process.env.MICROSOFT_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

/** Authority for sign-in: "organizations" (work/school accounts, any tenant) unless configured. */
export function authorityTenant(): string {
  const t = (process.env.MICROSOFT_AUTH_TENANT || "organizations").trim();
  return /^[\w.-]{1,100}$/.test(t) ? t : "organizations";
}

export const CALLBACK_PATH = "/api/sources/microsoft/callback";

export function newPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: pkceChallenge(verifier) };
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function buildAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state: string;
  codeChallenge: string;
  tenant?: string;
  loginHint?: string | null;
}): string {
  const url = new URL(`${LOGIN_BASE}/${input.tenant ?? authorityTenant()}/oauth2/v2.0/authorize`);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("scope", input.scopes.join(" "));
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  if (input.loginHint) url.searchParams.set("login_hint", input.loginHint);
  return url.toString();
}

/** Admin-consent URL (v2 endpoint) a tenant admin opens to approve Noviant for the whole organization. */
export function buildAdminConsentUrl(input: { clientId: string; redirectUri: string; state: string; tenant?: string | null }): string {
  const tenant = input.tenant && /^[\w.-]{1,100}$/.test(input.tenant) ? input.tenant : "organizations";
  const url = new URL(`${LOGIN_BASE}/${tenant}/v2.0/adminconsent`);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("scope", "https://graph.microsoft.com/.default");
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  return url.toString();
}

export interface MicrosoftTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  id_token?: string;
}

interface TokenErrorBody {
  error?: string;
  error_description?: string;
  error_codes?: number[];
}

/** The token endpoint said no. `reconnect` when the grant itself is gone. */
export class MicrosoftTokenError extends Error {
  readonly code: string;
  readonly reconnect: boolean;
  readonly adminConsent: boolean;
  constructor(code: string, description: string) {
    super(`Microsoft sign-in error: ${code}${description ? ` (${description.split(/\r?\n/)[0].slice(0, 200)})` : ""}`);
    this.name = "MicrosoftTokenError";
    this.code = code;
    this.adminConsent = isAdminConsentDescription(description);
    this.reconnect = ["invalid_grant", "interaction_required", "consent_required", "unauthorized_client", "invalid_client"].includes(code);
  }
}

/** AADSTS90094/90095 (admin approval needed), AADSTS65001 (consent missing), "admin" wording. */
export function isAdminConsentDescription(description: string | null | undefined): boolean {
  if (!description) return false;
  return /AADSTS(90094|90095|90099|65001|650056)|admin (approval|consent)|approval from an admin|only an admin/i.test(description);
}

async function tokenRequest(
  tenant: string,
  params: Record<string, string>,
  fetchImpl: typeof fetch = fetch
): Promise<MicrosoftTokenResponse> {
  const creds = microsoftCredentials();
  if (!creds) throw new MicrosoftConfigError();
  const body = new URLSearchParams({ client_id: creds.clientId, client_secret: creds.clientSecret, ...params });
  const res = await withRetry(async () => {
    const r = await fetchImpl(`${LOGIN_BASE}/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: body.toString(),
    });
    if (r.status === 429 || r.status >= 500) {
      throw new HttpError(`token endpoint ${r.status}`, r.status, parseRetryAfter(r.headers.get("retry-after")));
    }
    return r;
  }, { retries: 3 });
  const data = (await res.json().catch(() => ({}))) as MicrosoftTokenResponse & TokenErrorBody;
  if (!res.ok || !data.access_token) {
    throw new MicrosoftTokenError(data.error ?? `http_${res.status}`, data.error_description ?? "");
  }
  return data;
}

export async function exchangeCode(input: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  scopes: string[];
  fetch?: typeof fetch;
}): Promise<MicrosoftTokenResponse> {
  return tokenRequest(
    authorityTenant(),
    {
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: input.redirectUri,
      code_verifier: input.codeVerifier,
      scope: input.scopes.join(" "),
    },
    input.fetch
  );
}

export async function refreshAccessToken(input: {
  tenantId: string | null;
  refreshToken: string;
  scopes: string[];
  fetch?: typeof fetch;
}): Promise<MicrosoftTokenResponse> {
  return tokenRequest(
    input.tenantId || authorityTenant(),
    { grant_type: "refresh_token", refresh_token: input.refreshToken, scope: input.scopes.join(" ") },
    input.fetch
  );
}

/**
 * Claims of an ID token received directly from the token endpoint over TLS (OpenID Connect Core
 * 3.1.3.7 allows skipping the signature check in that case). Never use this on tokens from a browser.
 */
export function decodeIdTokenClaims(idToken: string | null | undefined): Record<string, unknown> {
  if (!idToken) return {};
  const parts = idToken.split(".");
  if (parts.length < 2) return {};
  try {
    const json = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return json && typeof json === "object" ? (json as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// ── Graph client ──────────────────────────────────────────────────────────────

export interface GraphPage<T> {
  value?: T[];
  "@odata.nextLink"?: string;
  "@odata.deltaLink"?: string;
}

export interface BatchRequest {
  id: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface BatchResponse {
  id: string;
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface GraphClientOptions {
  getToken: () => Promise<string>;
  /** Called after a 401 to get a fresh token. Without it, a 401 is final. */
  refreshToken?: () => Promise<string>;
  fetch?: typeof fetch;
  /** Injected in tests. */
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  /**
   * HTTP statuses worth retrying. Default: 429 and 5xx. Writes (send mail, post a message) pass
   * [429, 503], the answers that mean Graph did not act, so a retry can never send twice.
   */
  retryOn?: number[];
}

const MAX_BATCH = 20;
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

function graphErrorFrom(status: number, body: unknown, retryAfterMs: number | null): GraphError {
  const error = (body as { error?: { code?: string; message?: string } } | null)?.error;
  return new GraphError(status, error?.code ?? null, (error?.message ?? `HTTP ${status}`).slice(0, 300), retryAfterMs);
}

export class GraphClient {
  private readonly opts: GraphClientOptions;
  private readonly doFetch: typeof fetch;
  private readonly retryOn: Set<number>;

  constructor(opts: GraphClientOptions) {
    this.opts = opts;
    this.doFetch = opts.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
    this.retryOn = new Set(opts.retryOn ?? RETRYABLE);
  }

  static url(pathOrUrl: string): string {
    if (/^https:\/\//i.test(pathOrUrl)) {
      const u = new URL(pathOrUrl);
      // Follow only Graph links (nextLink/deltaLink); never send the token elsewhere.
      if (u.hostname !== "graph.microsoft.com") throw new GraphError(400, "InvalidHost", `Refusing to call ${u.hostname} with a Graph token`);
      return pathOrUrl;
    }
    return `${GRAPH_BASE}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
  }

  private retry<T>(fn: () => Promise<T>): Promise<T> {
    return withRetry(fn, {
      retries: 5,
      isRetryable: err => (err instanceof GraphError ? this.retryOn.has(err.status) : !this.opts.retryOn && isTransientError(err)),
      sleep: this.opts.sleep,
      signal: this.opts.signal,
    });
  }

  /** One HTTP call with retries and one refresh on 401. Returns the raw Response for non-JSON callers. */
  async raw(method: string, pathOrUrl: string, init: { headers?: Record<string, string>; body?: unknown; redirect?: RequestRedirect } = {}): Promise<Response> {
    const url = GraphClient.url(pathOrUrl);
    let refreshed = false;
    return this.retry(async () => {
      for (;;) {
        const token = await this.opts.getToken();
        const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json", ...(init.headers ?? {}) };
        let body: string | undefined;
        if (init.body !== undefined) {
          body = typeof init.body === "string" ? init.body : JSON.stringify(init.body);
          headers["Content-Type"] ??= "application/json";
        }
        const res = await this.doFetch(url, { method, headers, body, redirect: init.redirect, signal: this.opts.signal });
        if (res.status === 401 && !refreshed && this.opts.refreshToken) {
          refreshed = true;
          await res.body?.cancel().catch(() => undefined);
          await this.opts.refreshToken();
          continue;
        }
        if (res.status >= 400) {
          const parsed = await res.json().catch(() => null);
          throw graphErrorFrom(res.status, parsed, parseRetryAfter(res.headers.get("retry-after")));
        }
        return res;
      }
    });
  }

  async request<T>(method: string, pathOrUrl: string, init: { headers?: Record<string, string>; body?: unknown } = {}): Promise<T> {
    const res = await this.raw(method, pathOrUrl, init);
    if (res.status === 202 || res.status === 204) return {} as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  get<T>(pathOrUrl: string, headers?: Record<string, string>): Promise<T> {
    return this.request<T>("GET", pathOrUrl, { headers });
  }

  post<T>(pathOrUrl: string, body: unknown, headers?: Record<string, string>): Promise<T> {
    return this.request<T>("POST", pathOrUrl, { body, headers });
  }

  patch<T>(pathOrUrl: string, body: unknown): Promise<T> {
    return this.request<T>("PATCH", pathOrUrl, { body });
  }

  delete(pathOrUrl: string): Promise<unknown> {
    return this.request("DELETE", pathOrUrl);
  }

  /** Every item of a collection, following @odata.nextLink. Stops at `max` items. */
  async collect<T>(pathOrUrl: string, opts: { headers?: Record<string, string>; max?: number } = {}): Promise<T[]> {
    const out: T[] = [];
    let next: string | undefined = pathOrUrl;
    while (next) {
      const page: GraphPage<T> = await this.get<GraphPage<T>>(next, opts.headers);
      for (const item of page.value ?? []) {
        out.push(item);
        if (opts.max && out.length >= opts.max) return out;
      }
      next = page["@odata.nextLink"];
    }
    return out;
  }

  /**
   * Walk a delta query: calls `onPage` for each page and returns the final @odata.deltaLink.
   * Throws DeltaExpiredError when Graph says the stored link is no longer valid.
   */
  async delta<T>(pathOrUrl: string, onPage: (items: T[]) => Promise<void>, headers?: Record<string, string>): Promise<string | null> {
    let next: string | undefined = pathOrUrl;
    let deltaLink: string | null = null;
    try {
      while (next) {
        const page: GraphPage<T> = await this.get<GraphPage<T>>(next, headers);
        await onPage(page.value ?? []);
        next = page["@odata.nextLink"];
        if (page["@odata.deltaLink"]) deltaLink = page["@odata.deltaLink"];
      }
    } catch (err) {
      if (isDeltaExpired(err)) throw new DeltaExpiredError();
      throw err;
    }
    return deltaLink;
  }

  /**
   * JSON batching (https://learn.microsoft.com/graph/json-batching): up to 20 requests per call.
   * Items answered 429/503 are retried (honouring their Retry-After) up to 4 times.
   */
  async batch(requests: BatchRequest[]): Promise<Map<string, BatchResponse>> {
    const out = new Map<string, BatchResponse>();
    for (let i = 0; i < requests.length; i += MAX_BATCH) {
      let pending = requests.slice(i, i + MAX_BATCH);
      for (let attempt = 0; pending.length > 0; attempt++) {
        const res = await this.post<{ responses?: BatchResponse[] }>("/$batch", {
          requests: pending.map(r => ({
            id: r.id,
            method: r.method,
            url: r.url.startsWith("/") ? r.url : `/${r.url}`,
            ...(r.headers ? { headers: r.headers } : {}),
            ...(r.body !== undefined ? { body: r.body, headers: { "Content-Type": "application/json", ...(r.headers ?? {}) } } : {}),
          })),
        });
        const retry: BatchRequest[] = [];
        let waitMs = 0;
        for (const item of res.responses ?? []) {
          if (RETRYABLE.has(item.status) && attempt < 4) {
            const r = pending.find(p => p.id === item.id);
            if (r) retry.push(r);
            const after = parseRetryAfter(item.headers?.["Retry-After"] ?? item.headers?.["retry-after"]);
            waitMs = Math.max(waitMs, Math.min(after ?? 1000 * 2 ** attempt, 60_000));
            continue;
          }
          out.set(item.id, item);
        }
        pending = retry;
        if (pending.length) await (this.opts.sleep ?? (ms => new Promise(r => setTimeout(r, ms))))(waitMs);
      }
    }
    return out;
  }

  /**
   * Download a file. Graph answers /content with a 302 to a short-lived pre-authenticated URL; we
   * follow it ourselves WITHOUT the bearer token (it must never leave graph.microsoft.com).
   */
  async download(pathOrUrl: string, maxBytes: number): Promise<Buffer> {
    const res = await this.raw("GET", pathOrUrl, { redirect: "manual", headers: { Accept: "*/*" } });
    let final = res;
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location || !/^https:\/\//i.test(location)) throw new GraphError(502, "BadRedirect", "Download redirect without an https location");
      final = await this.retry(async () => {
        const r = await this.doFetch(location, { signal: this.opts.signal });
        if (r.status >= 400) throw new GraphError(r.status, null, "Download failed", parseRetryAfter(r.headers.get("retry-after")));
        return r;
      });
    }
    const length = Number(final.headers.get("content-length"));
    if (Number.isFinite(length) && length > maxBytes) {
      await final.body?.cancel().catch(() => undefined);
      throw new GraphError(413, "TooLarge", `File is ${length} bytes`);
    }
    const buffer = Buffer.from(await final.arrayBuffer());
    if (buffer.byteLength > maxBytes) throw new GraphError(413, "TooLarge", `File is ${buffer.byteLength} bytes`);
    return buffer;
  }
}

// ── A client for a stored source ──────────────────────────────────────────────

/** Refresh this long before the access token expires. */
const EXPIRY_SKEW_MS = 5 * 60_000;

export interface MicrosoftSourceConfig {
  tenantId?: string;
  microsoftUserId?: string;
  email?: string;
  userPrincipalName?: string;
  displayName?: string;
  scopes?: string[];
  [key: string]: unknown;
}

export function configOf(source: { config: unknown }): MicrosoftSourceConfig {
  return (source.config && typeof source.config === "object" && !Array.isArray(source.config) ? source.config : {}) as MicrosoftSourceConfig;
}

type TokenSource = Pick<Source, "id" | "type" | "accessToken" | "refreshToken" | "tokenExpiry" | "config">;

/**
 * A Graph client for a stored Microsoft source. Uses the stored access token while it is valid,
 * refreshes it (against the user's own tenant) when it is about to expire or Graph answers 401, and
 * saves the new access AND refresh token (encrypted). Throws MicrosoftReconnectError when the grant
 * is gone.
 */
export async function graphClientForSource(
  source: TokenSource,
  opts: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; signal?: AbortSignal; retryOn?: number[] } = {}
): Promise<GraphClient> {
  const product = productOfType(source.type);
  if (!product) throw new Error(`Source ${source.id} is not a Microsoft 365 source`);
  const info = MICROSOFT_PRODUCTS[product];
  if (!source.refreshToken) throw new MicrosoftReconnectError(info.label, "no refresh token is stored");
  if (!microsoftCredentials()) throw new MicrosoftConfigError();

  const config = configOf(source);
  let refreshToken: string;
  let accessToken: string | null;
  try {
    refreshToken = decrypt(source.refreshToken);
    accessToken = source.accessToken ? decrypt(source.accessToken) : null;
  } catch {
    throw new MicrosoftReconnectError(info.label, "the stored token could not be decrypted");
  }
  let expiresAt = source.tokenExpiry ? source.tokenExpiry.getTime() : 0;
  // Refresh with the scopes that were granted (asking for more would fail without new consent).
  const scopes = config.scopes?.length ? [...new Set([...config.scopes, "offline_access"])] : productScopes(product);
  let inflight: Promise<string> | null = null;

  const refresh = async (): Promise<string> => {
    inflight ??= (async () => {
      try {
        const tokens = await refreshAccessToken({ tenantId: config.tenantId ?? null, refreshToken, scopes, fetch: opts.fetch });
        accessToken = tokens.access_token;
        expiresAt = Date.now() + (tokens.expires_in ?? 3600) * 1000;
        const data: Prisma.SourceUpdateInput = { accessToken: encrypt(tokens.access_token), tokenExpiry: new Date(expiresAt) };
        if (tokens.refresh_token) {
          refreshToken = tokens.refresh_token;
          data.refreshToken = encrypt(tokens.refresh_token);
        }
        await prisma.source.update({ where: { id: source.id }, data }).catch(err =>
          console.warn(`[Microsoft] Could not save refreshed token for source ${source.id}:`, err instanceof Error ? err.message : err)
        );
        return tokens.access_token;
      } catch (err) {
        if (err instanceof MicrosoftTokenError) {
          if (err.adminConsent) throw new MicrosoftAdminConsentError();
          if (err.reconnect) throw new MicrosoftReconnectError(info.label, err.code);
        }
        throw err;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  };

  return new GraphClient({
    getToken: async () => (accessToken && expiresAt - Date.now() > EXPIRY_SKEW_MS ? accessToken : refresh()),
    refreshToken: refresh,
    fetch: opts.fetch,
    sleep: opts.sleep,
    signal: opts.signal,
    retryOn: opts.retryOn,
  });
}

export async function loadMicrosoftSource(sourceId: string, expectedType: MicrosoftSourceType): Promise<Source> {
  const source = await prisma.source.findUnique({ where: { id: sourceId } });
  if (!source) throw new Error(`Source ${sourceId} not found`);
  if (source.type !== expectedType) throw new Error(`Source ${sourceId} is not a ${expectedType} source`);
  return source;
}

// ── Identity ──────────────────────────────────────────────────────────────────

export interface MicrosoftAccount {
  id: string;
  tenantId: string | null;
  mail: string | null;
  userPrincipalName: string | null;
  displayName: string | null;
}

/** The mailbox/sign-in address of an account: `mail`, else a UPN that looks like an address. */
export function accountEmail(account: Pick<MicrosoftAccount, "mail" | "userPrincipalName">): string | null {
  return normalizeEmail(account.mail) ?? (account.userPrincipalName?.includes("#EXT#") ? null : normalizeEmail(account.userPrincipalName));
}

/**
 * Record that this Noviant user is this Entra user (provider "microsoft", id = Entra object id), how
 * restricted documents are matched to Noviant users. The email is stored only when it is proven: it
 * equals the Noviant account's own email, or the ID token says the domain owner verified it
 * (`xms_edov`, an optional claim). A multi-tenant app must not trust `mail` otherwise: any tenant
 * admin can set any address on their users. An identity owned by another Noviant user is not moved.
 */
export async function upsertMicrosoftIdentity(
  userId: string,
  account: { id: string; email: string | null },
  opts: { emailVerified: boolean }
): Promise<"created" | "updated" | "unchanged" | "conflict"> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  const sameAsLogin = !!account.email && normalizeEmail(user?.email) === account.email;
  const email = account.email && (opts.emailVerified || sameAsLogin) ? account.email : null;
  const key = { provider_externalId: { provider: MICROSOFT_PROVIDER, externalId: account.id } };
  const existing = await prisma.externalIdentity.findUnique({ where: key, select: { id: true, userId: true, email: true } });
  if (!existing) {
    await prisma.externalIdentity.create({ data: { userId, provider: MICROSOFT_PROVIDER, externalId: account.id, email } });
    return "created";
  }
  if (existing.userId !== userId) {
    console.warn("[Microsoft] This Microsoft account is already linked to another Noviant user; identity not changed.");
    return "conflict";
  }
  if (email && existing.email !== email) {
    await prisma.externalIdentity.update({ where: { id: existing.id }, data: { email } });
    return "updated";
  }
  return "unchanged";
}

// ── Small shared helpers ──────────────────────────────────────────────────────

/** Merge keys into Source.syncCursor without clobbering keys other writers own (subscriptions…). */
export async function mergeSyncCursor(sourceId: string, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
  const current = await prisma.source.findUnique({ where: { id: sourceId }, select: { syncCursor: true } });
  const base = current?.syncCursor && typeof current.syncCursor === "object" && !Array.isArray(current.syncCursor) ? (current.syncCursor as Record<string, unknown>) : {};
  const next: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete next[k];
    else next[k] = v;
  }
  await prisma.source.update({ where: { id: sourceId }, data: { syncCursor: next as Prisma.InputJsonObject } });
  return next;
}

export function cursorOf<T>(source: { syncCursor: unknown }): T {
  return (source.syncCursor && typeof source.syncCursor === "object" && !Array.isArray(source.syncCursor) ? source.syncCursor : {}) as T;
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

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'" };

/** HTML (Teams messages, Outlook/Calendar bodies) to readable plain text. */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return "";
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Days of history to index: Source.config.lookbackDays, else the env var, else the default. */
export function lookbackDays(config: Record<string, unknown>, envName: string, fallback: number): number {
  for (const value of [config.lookbackDays, process.env[envName]]) {
    const n = Number(value);
    if (value !== undefined && value !== null && value !== "" && Number.isFinite(n) && n >= 1) return Math.min(Math.round(n), 3650);
  }
  return fallback;
}

/** OData string literal: single quotes doubled. */
export function odataString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}
