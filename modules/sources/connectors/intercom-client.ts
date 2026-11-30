/**
 * Intercom REST API access for one source (https://developers.intercom.com/docs/references/rest-api/).
 *
 * OAuth: https://app.intercom.com/oauth → POST https://api.intercom.io/auth/eagle/token. Intercom
 * access tokens do not expire; they stop working when the workspace uninstalls the app (then the
 * person reconnects). Permissions ("scopes") are set on the app in the Intercom Developer Hub, not in
 * the authorize URL. Workspaces live in one region (US, EU or AU) and must be called on that
 * region's host; the callback finds it with /me and stores it (an allowlisted host) in the config.
 * Every request sends `Intercom-Version` so payload shapes stay stable.
 */
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { HttpError, parseRetryAfter, retryPolicyFor, withRetry } from "@/lib/retry";

export const INTERCOM_PROVIDER = "intercom";
export const INTERCOM_VERSION = "2.11";
export const INTERCOM_TOKEN_URL = "https://api.intercom.io/auth/eagle/token";
export const INTERCOM_HOSTS = ["https://api.intercom.io", "https://api.eu.intercom.io", "https://api.au.intercom.io"] as const;
export const INTERCOM_RECONNECT = "Intercom access was revoked (the app was removed from the workspace). Reconnect Intercom from Sources.";

export class IntercomAuthError extends Error {
  constructor(message = INTERCOM_RECONNECT) {
    super(message);
    this.name = "IntercomAuthError";
  }
}

export interface IntercomDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export function intercomOAuthApp(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.INTERCOM_CLIENT_ID?.trim();
  const clientSecret = process.env.INTERCOM_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function isIntercomHost(value: unknown): value is (typeof INTERCOM_HOSTS)[number] {
  return typeof value === "string" && (INTERCOM_HOSTS as readonly string[]).includes(value);
}

export async function exchangeIntercomCode(code: string, deps: IntercomDeps = {}): Promise<string> {
  const app = intercomOAuthApp();
  if (!app) throw new Error("Intercom is not configured: set INTERCOM_CLIENT_ID and INTERCOM_CLIENT_SECRET");
  const doFetch = deps.fetch ?? fetch;
  const res = await withRetry(
    async () => {
      const r = await doFetch(INTERCOM_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ code, client_id: app.clientId, client_secret: app.clientSecret }),
      });
      if (r.status === 429 || r.status >= 500) throw new HttpError(`Intercom token endpoint HTTP ${r.status}`, r.status);
      return r;
    },
    { retries: 2, sleep: deps.sleep }
  );
  const body = (await res.json().catch(() => ({}))) as { token?: string; access_token?: string };
  const token = body.access_token ?? body.token;
  if (!res.ok || !token) throw new Error(`Intercom token exchange failed (HTTP ${res.status})`);
  return token;
}

export interface IntercomClient {
  apiBase: string;
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
}

function rateLimitWait(res: Response, now: number): number | null {
  const header = parseRetryAfter(res.headers.get("retry-after"), now);
  if (header !== null) return header;
  const reset = Number(res.headers.get("x-ratelimit-reset"));
  return Number.isFinite(reset) && reset > 0 ? Math.max(1000, reset * 1000 - now) : null;
}

export function intercomClient(apiBase: string, token: string, deps: IntercomDeps = {}): IntercomClient {
  if (!isIntercomHost(apiBase)) throw new Error("Unknown Intercom API host");
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const call = <T>(method: string, path: string, body?: unknown): Promise<T> =>
    withRetry(
      async () => {
        if (!path.startsWith("/")) throw new Error("Intercom paths must be relative");
        const res = await doFetch(`${apiBase}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            "Intercom-Version": INTERCOM_VERSION,
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        if (res.status === 429 || res.status >= 500) {
          await res.body?.cancel().catch(() => undefined);
          throw new HttpError(`Intercom API HTTP ${res.status}`, res.status, res.status === 429 ? rateLimitWait(res, now()) : null);
        }
        const text = await res.text();
        const json = text ? (JSON.parse(text) as unknown) : {};
        if (res.status === 401) throw new IntercomAuthError();
        if (!res.ok) {
          const first = (json as { errors?: Array<{ code?: string; message?: string }> }).errors?.[0];
          throw new HttpError(`Intercom API HTTP ${res.status}${first?.message ? `: ${first.message}` : first?.code ? `: ${first.code}` : ""}`, res.status);
        }
        return json as T;
      },
      // Replies and notes are retried only on 429/503; /search POSTs are reads.
      { retries: 4, sleep: deps.sleep, isRetryable: retryPolicyFor(method, { readOnly: /\/search$/.test(path) }) }
    );
  return { apiBase, get: <T>(path: string) => call<T>("GET", path), post: <T>(path: string, body: unknown) => call<T>("POST", path, body) };
}

export interface IntercomAdmin {
  type?: string;
  id: string;
  name?: string | null;
  email?: string | null;
  app?: { id_code?: string; name?: string | null; region?: string | null } | null;
}

/** The workspace's region: the first host where /me accepts the token. */
export async function discoverIntercomWorkspace(token: string, deps: IntercomDeps = {}): Promise<{ apiBase: string; me: IntercomAdmin }> {
  let lastError: unknown = null;
  for (const host of INTERCOM_HOSTS) {
    try {
      const me = await intercomClient(host, token, deps).get<IntercomAdmin>("/me");
      if (me?.id) return { apiBase: host, me };
    } catch (err) {
      lastError = err;
      if (!(err instanceof IntercomAuthError)) throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new IntercomAuthError();
}

export async function intercomClientForSource(sourceId: string, deps: IntercomDeps = {}): Promise<IntercomClient> {
  const source = await prisma.source.findUnique({ where: { id: sourceId }, select: { accessToken: true, config: true } });
  if (!source) throw new Error(`Source ${sourceId} not found`);
  if (!source.accessToken) throw new IntercomAuthError("This Intercom source has no access token. Reconnect Intercom from Sources.");
  const apiBase = (source.config as { intercomApiBase?: unknown } | null)?.intercomApiBase;
  return intercomClient(isIntercomHost(apiBase) ? apiBase : INTERCOM_HOSTS[0], decrypt(source.accessToken), deps);
}
