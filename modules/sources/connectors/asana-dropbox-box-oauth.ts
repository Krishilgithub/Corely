/**
 * OAuth token handling and an authorized REST client shared by the Asana, Dropbox and Box connectors
 * (CON-10 token refresh, CON-15 retries).
 *
 * All three issue short-lived access tokens plus a refresh token:
 *  - Asana: access token ~1 h; the refresh token is long-lived and does not rotate.
 *  - Dropbox: access token ~4 h with `token_access_type=offline`; the refresh token does not rotate.
 *  - Box: access token ~60 min; the refresh token is SINGLE USE (rotates on every refresh, 60-day life).
 *
 * Tokens are stored encrypted on the Source (accessToken / refreshToken / tokenExpiry). We refresh 5
 * minutes before expiry and once more on a 401, and save the new pair at once with an optimistic
 * `updateMany where refreshToken = <old>`. With rotating refresh tokens two workers can race: the loser
 * gets `invalid_grant`, re-reads the row, and uses the access token the winner saved. A refresh that is
 * refused for good raises ProviderReconnectError ("Reconnect <Tool> from Sources").
 *
 * Requests go through withRetry: 429 and 5xx are retried, honouring Retry-After. Writes (POST/PATCH
 * that create something) are retried only on 429/503; Dropbox's read RPCs are POSTs and count as reads.
 */
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { HttpError, parseRetryAfter, retryPolicyFor, withRetry } from "@/lib/retry";

/** Dropbox API v2 endpoints that only read, though Dropbox sends every RPC as POST. */
const DROPBOX_READ_RPC = /\/2\/(files\/(list_folder|get_metadata|download|get_temporary_link|search|export|list_revisions)|sharing\/(list|get)_|users\/get_|team\/(members\/list|groups\/(list|members\/list)))/;

export type WorkFilesProvider = "asana" | "dropbox" | "box";

export interface OAuthProviderConfig {
  id: WorkFilesProvider;
  label: string;
  tokenUrl: string;
  clientIdEnv: string;
  clientSecretEnv: string;
}

export const ASANA_OAUTH: OAuthProviderConfig = {
  id: "asana",
  label: "Asana",
  tokenUrl: "https://app.asana.com/-/oauth_token",
  clientIdEnv: "ASANA_CLIENT_ID",
  clientSecretEnv: "ASANA_CLIENT_SECRET",
};

export const DROPBOX_OAUTH: OAuthProviderConfig = {
  id: "dropbox",
  label: "Dropbox",
  tokenUrl: "https://api.dropboxapi.com/oauth2/token",
  clientIdEnv: "DROPBOX_APP_KEY",
  clientSecretEnv: "DROPBOX_APP_SECRET",
};

export const BOX_OAUTH: OAuthProviderConfig = {
  id: "box",
  label: "Box",
  tokenUrl: "https://api.box.com/oauth2/token",
  clientIdEnv: "BOX_CLIENT_ID",
  clientSecretEnv: "BOX_CLIENT_SECRET",
};

/** Refresh this long before the access token expires. */
const REFRESH_MARGIN_MS = 5 * 60_000;

/** The connection can no longer be used or refreshed: the person has to reconnect. */
export class ProviderReconnectError extends Error {
  readonly provider: WorkFilesProvider;
  constructor(provider: OAuthProviderConfig, message?: string) {
    super(message ?? `${provider.label} access was revoked or has expired. Reconnect ${provider.label} from Sources.`);
    this.name = "ProviderReconnectError";
    this.provider = provider.id;
  }
}

/** A non-2xx answer from the provider API, with its parsed body (never contains our token). */
export class ProviderHttpError extends HttpError {
  readonly body: unknown;
  constructor(message: string, status: number, body: unknown, retryAfterMs: number | null = null) {
    super(message, status, retryAfterMs);
    this.name = "ProviderHttpError";
    this.body = body;
  }
}

export interface OAuthDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  [key: string]: unknown;
}

export function oauthApp(provider: OAuthProviderConfig): { clientId: string; clientSecret: string } {
  const clientId = process.env[provider.clientIdEnv]?.trim();
  const clientSecret = process.env[provider.clientSecretEnv]?.trim();
  if (!clientId || !clientSecret) {
    throw new Error(`${provider.label} is not configured: set ${provider.clientIdEnv} and ${provider.clientSecretEnv}`);
  }
  return { clientId, clientSecret };
}

export function isOAuthConfigured(provider: OAuthProviderConfig): boolean {
  return Boolean(process.env[provider.clientIdEnv]?.trim() && process.env[provider.clientSecretEnv]?.trim());
}

/** Source columns for a token response (encrypted). Keeps the stored refresh token if none came back. */
export function tokenColumns(token: TokenResponse, now = Date.now()) {
  return {
    accessToken: encrypt(token.access_token),
    ...(token.refresh_token ? { refreshToken: encrypt(token.refresh_token) } : {}),
    tokenExpiry: token.expires_in ? new Date(now + Number(token.expires_in) * 1000) : null,
  };
}

/** POST to the provider's token endpoint (authorization_code or refresh_token grant). */
export async function requestToken(
  provider: OAuthProviderConfig,
  params: Record<string, string>,
  deps: OAuthDeps = {}
): Promise<TokenResponse> {
  const { clientId, clientSecret } = oauthApp(provider);
  const doFetch = deps.fetch ?? fetch;
  const res = await withRetry(
    async () => {
      const r = await doFetch(provider.tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({ ...params, client_id: clientId, client_secret: clientSecret }).toString(),
      });
      if (r.status === 429 || r.status >= 500) {
        throw new HttpError(`${provider.label} token endpoint HTTP ${r.status}`, r.status, parseRetryAfter(r.headers.get("retry-after")));
      }
      return r;
    },
    { retries: 2, sleep: deps.sleep }
  );
  const body = (await res.json().catch(() => ({}))) as Partial<TokenResponse> & { error?: string };
  if (!res.ok || typeof body.access_token !== "string" || !body.access_token) {
    // invalid_grant / invalid_client: revoked, expired or already-used refresh token.
    if (res.status === 400 || res.status === 401) throw new ProviderReconnectError(provider);
    throw new Error(`${provider.label} token request failed (HTTP ${res.status}${body.error ? `, ${String(body.error)}` : ""})`);
  }
  return body as TokenResponse;
}

/**
 * Exchange the stored refresh token and save the result. If another worker refreshed first (the
 * stored refresh token changed under us, or ours was already used), use what it saved.
 */
export async function refreshSourceToken(provider: OAuthProviderConfig, sourceId: string, deps: OAuthDeps = {}): Promise<string> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, accessToken: true, refreshToken: true },
  });
  if (!source) throw new Error(`Source ${sourceId} not found`);
  if (!source.refreshToken) throw new ProviderReconnectError(provider);

  let token: TokenResponse;
  try {
    token = await requestToken(provider, { grant_type: "refresh_token", refresh_token: decrypt(source.refreshToken) }, deps);
  } catch (err) {
    if (err instanceof ProviderReconnectError) {
      const latest = await prisma.source.findUnique({ where: { id: source.id }, select: { accessToken: true, refreshToken: true } });
      if (latest?.refreshToken && latest.refreshToken !== source.refreshToken && latest.accessToken) return decrypt(latest.accessToken);
    }
    throw err;
  }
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

export interface ProviderClient {
  /**
   * Authorized fetch (absolute URL). Retries 429/5xx; refreshes once on 401. Returns the Response for
   * every other status so callers can handle 404/409/412 themselves.
   */
  fetch(url: string, init?: RequestInit): Promise<Response>;
  /** fetch + JSON body; throws ProviderHttpError for non-2xx answers. */
  json<T>(url: string, init?: RequestInit): Promise<T>;
}

/** Parsed JSON body of a response, or null. */
export async function readJson(res: Response): Promise<unknown> {
  const text = await res.text().catch(() => "");
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text.slice(0, 500);
  }
}

/** Short, token-free description of an error body for messages. */
export function errorSummary(body: unknown): string {
  if (!body) return "";
  if (typeof body === "string") return body.slice(0, 200);
  const b = body as Record<string, unknown>;
  if (typeof b.error_summary === "string") return b.error_summary;
  if (Array.isArray(b.errors) && b.errors[0] && typeof (b.errors[0] as { message?: unknown }).message === "string") {
    return (b.errors[0] as { message: string }).message;
  }
  if (typeof b.message === "string") return b.message;
  if (typeof b.code === "string") return b.code;
  return "";
}

/** An authorized client for one source that refreshes its token when needed. */
export async function providerClientForSource(provider: OAuthProviderConfig, sourceId: string, deps: OAuthDeps = {}): Promise<ProviderClient> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, accessToken: true, refreshToken: true, tokenExpiry: true },
  });
  if (!source) throw new Error(`Source ${sourceId} not found`);
  if (!source.accessToken) throw new ProviderReconnectError(provider, `This ${provider.label} source has no access token. Reconnect ${provider.label} from Sources.`);
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;

  let token: string;
  if (source.refreshToken && source.tokenExpiry && source.tokenExpiry.getTime() - REFRESH_MARGIN_MS <= now()) {
    token = await refreshSourceToken(provider, source.id, deps);
  } else {
    token = decrypt(source.accessToken);
  }

  const send = (url: string, init: RequestInit) =>
    withRetry(
      async () => {
        const headers = new Headers(init.headers);
        headers.set("Authorization", `Bearer ${token}`);
        const res = await doFetch(url, { ...init, headers });
        if (res.status === 429 || res.status >= 500) {
          const retryAfter = parseRetryAfter(res.headers.get("retry-after"), now());
          const body = await readJson(res);
          throw new ProviderHttpError(`${provider.label} API HTTP ${res.status}`, res.status, body, retryAfter);
        }
        return res;
      },
      { retries: 4, sleep: deps.sleep, isRetryable: retryPolicyFor(init.method, { readOnly: DROPBOX_READ_RPC.test(url) }) }
    );

  const authorizedFetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const res = await send(url, init);
    if (res.status !== 401) return res;
    await res.body?.cancel().catch(() => undefined);
    // Expired early or revoked: one refresh, then give up with a reconnect message.
    if (!source.refreshToken) throw new ProviderReconnectError(provider);
    token = await refreshSourceToken(provider, source.id, deps);
    source.refreshToken = (await prisma.source.findUnique({ where: { id: source.id }, select: { refreshToken: true } }))?.refreshToken ?? null;
    const again = await send(url, init);
    if (again.status === 401) throw new ProviderReconnectError(provider);
    return again;
  };

  return {
    fetch: authorizedFetch,
    async json<T>(url: string, init: RequestInit = {}): Promise<T> {
      const res = await authorizedFetch(url, init);
      const body = await readJson(res);
      if (!res.ok) {
        const summary = errorSummary(body);
        throw new ProviderHttpError(`${provider.label} API HTTP ${res.status}${summary ? `: ${summary}` : ""}`, res.status, body);
      }
      return body as T;
    },
  };
}

/** Is this the provider's "not found" (deleted or no longer visible)? */
export function isNotFound(err: unknown): boolean {
  return err instanceof ProviderHttpError && (err.status === 404 || err.status === 410);
}

// ── Source config helpers ─────────────────────────────────────────────────────

/**
 * Set (or with `null` remove) `config[topKey][subKey]` in one SQL statement, so a webhook handshake and
 * a running sync that both write the source's config never overwrite each other's keys.
 */
export async function setSourceConfigEntry(sourceId: string, topKey: string, subKey: string, value: unknown | null): Promise<void> {
  if (value === null) {
    await prisma.$executeRaw`
      UPDATE sources
         SET config = jsonb_set(COALESCE(config, '{}'::jsonb), ARRAY[${topKey}::text],
                                COALESCE(config -> ${topKey}::text, '{}'::jsonb) - ${subKey}::text, true)
       WHERE id = ${sourceId}::uuid`;
    return;
  }
  await prisma.$executeRaw`
    UPDATE sources
       SET config = jsonb_set(COALESCE(config, '{}'::jsonb), ARRAY[${topKey}::text],
                              COALESCE(config -> ${topKey}::text, '{}'::jsonb) || jsonb_build_object(${subKey}::text, ${JSON.stringify(value)}::jsonb), true)
     WHERE id = ${sourceId}::uuid`;
}

/** Merge top-level keys into Source.config in one statement (keeps keys others wrote meanwhile). */
export async function mergeSourceConfig(sourceId: string, patch: Record<string, unknown>): Promise<void> {
  await prisma.$executeRaw`
    UPDATE sources SET config = COALESCE(config, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb WHERE id = ${sourceId}::uuid`;
}

// ── Shared sync helpers ──────────────────────────────────────────────────────

/** Default time budget for one sync run (a Vercel function has 300 s). */
export const DEFAULT_SYNC_BUDGET_MS = 200_000;

export class OutOfTime extends Error {
  constructor() {
    super("Sync time budget used up");
    this.name = "OutOfTime";
  }
}

export function syncDeadline(budgetMs?: number, now: () => number = Date.now): () => void {
  const budget = budgetMs ?? (Number(process.env.CONNECTOR_SYNC_BUDGET_MS) || DEFAULT_SYNC_BUDGET_MS);
  const deadline = now() + budget;
  return () => {
    if (now() > deadline) throw new OutOfTime();
  };
}

/** Records skipped files by reason and builds the run's summary, like the Drive connector. */
export class SkipLog {
  private reasons = new Map<string, number>();
  failures = 0;
  note(reason: string) {
    this.reasons.set(reason, (this.reasons.get(reason) ?? 0) + 1);
  }
  summary(noun = "file"): { status?: "partial"; error?: string } {
    const parts: string[] = [];
    if (this.failures) parts.push(`${this.failures} ${noun}${this.failures === 1 ? "" : "s"} could not be downloaded and will be retried`);
    const skips = [...this.reasons.entries()].map(([reason, n]) => `${n} ${reason}`);
    if (skips.length) parts.push(`skipped ${skips.join(", ")}`);
    if (!parts.length) return {};
    return { status: this.failures ? "partial" : undefined, error: `${parts.join("; ")}.` };
  }
}

/** Public webhooks need an https address the provider can reach (not localhost). */
export function publicHttpsBase(base: string): boolean {
  try {
    const u = new URL(base);
    return u.protocol === "https:" && !/^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(u.hostname);
  } catch {
    return false;
  }
}

/** Free-mail domains: never turned into a "whole domain" principal. */
const PUBLIC_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "icloud.com",
  "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "gmx.de", "yandex.com", "mail.com", "zoho.com",
]);

export function companyDomainOf(email: string | null | undefined): string | null {
  const domain = email?.split("@")[1]?.trim().toLowerCase();
  if (!domain || PUBLIC_MAIL_DOMAINS.has(domain)) return null;
  return domain;
}
