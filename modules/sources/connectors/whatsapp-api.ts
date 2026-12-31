/**
 * WhatsApp Business Cloud API (Meta Graph API) calls used by the WhatsApp connector, its connect
 * routes and the send-template action. https://developers.facebook.com/docs/whatsapp/cloud-api
 *
 * Credentials: a token (System User token from the manual form, or the business token from Embedded
 * Signup) plus, when known, the Meta app secret, which adds `appsecret_proof` to every call (required
 * by apps that enable "Require app secret", and proof that the secret entered matches the token's app).
 * Every call goes to graph.facebook.com; media downloads only to Meta's CDN hosts.
 * Errors: Graph code 190 (or HTTP 401) = the token no longer works → WhatsappAuthError (reconnect);
 * throttling codes and 5xx are retried with backoff.
 */
import { createHmac } from "node:crypto";
import { HttpError, parseRetryAfter, withRetry } from "@/lib/retry";

export const WHATSAPP_PROVIDER = "whatsapp";
export const GRAPH_HOST = "https://graph.facebook.com";
export const WHATSAPP_RECONNECT = "WhatsApp access is no longer valid (the token expired or was revoked). Reconnect WhatsApp Business from Sources.";
/** Graph error codes that mean "slow down". */
const THROTTLE_CODES = new Set([4, 17, 32, 613, 80007, 130429, 131056]);
const MEDIA_HOST_SUFFIXES = [".fbsbx.com", ".whatsapp.net", ".fbcdn.net", ".facebook.com"];

export class WhatsappAuthError extends Error {
  constructor(message = WHATSAPP_RECONNECT) {
    super(message);
    this.name = "WhatsappAuthError";
  }
}

/** A Graph API error that retrying cannot fix (bad id, missing permission, template problems…). */
export class GraphError extends HttpError {
  readonly code: number | null;
  readonly subcode: number | null;
  constructor(message: string, status: number, code: number | null, subcode: number | null) {
    super(message, status);
    this.name = "GraphError";
    this.code = code;
    this.subcode = subcode;
  }
}

export interface GraphDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface GraphCredentials {
  token: string;
  /** Meta app secret of the app the token belongs to; adds appsecret_proof. */
  appSecret?: string | null;
}

export function graphVersion(): string {
  const v = process.env.WHATSAPP_GRAPH_VERSION?.trim();
  return v && /^v\d{1,3}\.\d{1,2}$/.test(v) ? v : "v23.0";
}

/** Noviant's own Meta app (Embedded Signup and app-level webhooks). */
export function whatsappMetaApp(): { appId: string | null; appSecret: string | null; configId: string | null } {
  return {
    appId: process.env.WHATSAPP_APP_ID?.trim() || null,
    appSecret: process.env.WHATSAPP_APP_SECRET?.trim() || null,
    configId: process.env.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID?.trim() || null,
  };
}

export function appSecretProof(token: string, appSecret: string): string {
  return createHmac("sha256", appSecret).update(token).digest("hex");
}

const PATH_RE = /^[A-Za-z0-9_./-]+$/;

interface GraphErrorBody {
  error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string; error_data?: { details?: string } };
}

export async function graphRequest<T>(
  creds: GraphCredentials,
  method: "GET" | "POST" | "DELETE",
  path: string,
  options: { query?: Record<string, string>; body?: unknown } = {},
  deps: GraphDeps = {}
): Promise<T> {
  if (!PATH_RE.test(path) || path.includes("..")) throw new Error("Invalid Graph API path");
  const url = new URL(`${GRAPH_HOST}/${graphVersion()}/${path.replace(/^\/+/, "")}`);
  for (const [k, v] of Object.entries(options.query ?? {})) url.searchParams.set(k, v);
  if (creds.appSecret) url.searchParams.set("appsecret_proof", appSecretProof(creds.token, creds.appSecret));
  const doFetch = deps.fetch ?? fetch;
  return withRetry(
    async () => {
      const res = await doFetch(url.toString(), {
        method,
        headers: {
          Authorization: `Bearer ${creds.token}`,
          Accept: "application/json",
          ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      });
      const text = await res.text();
      let json: unknown = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        json = {};
      }
      if (res.ok) return json as T;
      const err = (json as GraphErrorBody).error ?? {};
      const code = typeof err.code === "number" ? err.code : null;
      if (code === 190 || res.status === 401) throw new WhatsappAuthError();
      if (res.status >= 500 || res.status === 429 || (code !== null && THROTTLE_CODES.has(code))) {
        throw new HttpError(`WhatsApp API HTTP ${res.status}${code ? ` (code ${code})` : ""}`, res.status >= 500 ? res.status : 429, parseRetryAfter(res.headers.get("retry-after")));
      }
      const message = err.error_user_msg || err.error_data?.details || err.message || `HTTP ${res.status}`;
      throw new GraphError(`WhatsApp API: ${message}`.slice(0, 400), res.status, code, typeof err.error_subcode === "number" ? err.error_subcode : null);
    },
    { retries: 3, sleep: deps.sleep }
  );
}

export interface WhatsappPhoneNumber {
  id: string;
  display_phone_number?: string;
  verified_name?: string;
  quality_rating?: string;
  platform_type?: string;
  status?: string;
}

const PHONE_FIELDS = "id,display_phone_number,verified_name,quality_rating,platform_type,status";

export function getPhoneNumber(creds: GraphCredentials, phoneNumberId: string, deps: GraphDeps = {}): Promise<WhatsappPhoneNumber> {
  return graphRequest<WhatsappPhoneNumber>(creds, "GET", phoneNumberId, { query: { fields: PHONE_FIELDS } }, deps);
}

export async function listWabaPhoneNumbers(creds: GraphCredentials, wabaId: string, deps: GraphDeps = {}): Promise<WhatsappPhoneNumber[]> {
  const out: WhatsappPhoneNumber[] = [];
  let after: string | null = null;
  for (let page = 0; page < 20; page++) {
    const data: { data?: WhatsappPhoneNumber[]; paging?: { cursors?: { after?: string }; next?: string } } = await graphRequest(
      creds,
      "GET",
      `${wabaId}/phone_numbers`,
      { query: { fields: PHONE_FIELDS, limit: "100", ...(after ? { after } : {}) } },
      deps
    );
    out.push(...(data.data ?? []));
    after = data.paging?.next ? data.paging.cursors?.after ?? null : null;
    if (!after) break;
  }
  return out;
}

/**
 * Subscribe the token's app to the WABA's webhooks. With `override`, deliveries for this WABA go to
 * that callback URL (Meta verifies it at once with a GET carrying `verify_token`).
 */
export async function subscribeAppToWaba(creds: GraphCredentials, wabaId: string, override: { callbackUrl: string; verifyToken: string } | null, deps: GraphDeps = {}): Promise<void> {
  const body = override ? { override_callback_uri: override.callbackUrl, verify_token: override.verifyToken } : undefined;
  const res = await graphRequest<{ success?: boolean }>(creds, "POST", `${wabaId}/subscribed_apps`, body ? { body } : {}, deps);
  if (res.success === false) throw new GraphError("WhatsApp API: subscribing the app to the account failed", 400, null, null);
}

/** Embedded Signup: exchange the code for the business token. */
export async function exchangeEmbeddedSignupCode(code: string, redirectUri: string, deps: GraphDeps = {}): Promise<{ access_token: string; expires_in?: number }> {
  const app = whatsappMetaApp();
  if (!app.appId || !app.appSecret) throw new Error("WhatsApp Embedded Signup is not configured: set WHATSAPP_APP_ID and WHATSAPP_APP_SECRET");
  const url = new URL(`${GRAPH_HOST}/${graphVersion()}/oauth/access_token`);
  url.searchParams.set("client_id", app.appId);
  url.searchParams.set("client_secret", app.appSecret);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("code", code);
  const doFetch = deps.fetch ?? fetch;
  const res = await withRetry(
    async () => {
      const r = await doFetch(url.toString(), { headers: { Accept: "application/json" } });
      if (r.status >= 500 || r.status === 429) throw new HttpError(`Meta token endpoint HTTP ${r.status}`, r.status);
      return r;
    },
    { retries: 2, sleep: deps.sleep }
  );
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
  if (!res.ok || !body.access_token) throw new Error(`Meta token exchange failed (HTTP ${res.status})`);
  return { access_token: body.access_token, expires_in: body.expires_in };
}

/** Which WhatsApp Business Accounts the business granted in Embedded Signup (granular scopes), and the Meta user. */
export async function grantedWabas(token: string, deps: GraphDeps = {}): Promise<{ wabaIds: string[]; userId: string | null }> {
  const app = whatsappMetaApp();
  if (!app.appId || !app.appSecret) throw new Error("WhatsApp Embedded Signup is not configured: set WHATSAPP_APP_ID and WHATSAPP_APP_SECRET");
  const data = await graphRequest<{ data?: { user_id?: string; granular_scopes?: Array<{ scope?: string; target_ids?: string[] }> } }>(
    { token: `${app.appId}|${app.appSecret}` },
    "GET",
    "debug_token",
    { query: { input_token: token } },
    deps
  );
  const ids = new Set<string>();
  for (const s of data.data?.granular_scopes ?? []) {
    if (s.scope === "whatsapp_business_management" || s.scope === "whatsapp_business_messaging") for (const id of s.target_ids ?? []) if (/^\d+$/.test(id)) ids.add(id);
  }
  return { wabaIds: [...ids], userId: data.data?.user_id ?? null };
}

export interface WhatsappMediaInfo {
  url: string;
  mime_type?: string;
  file_size?: number;
  sha256?: string;
}

export function isMetaMediaHost(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && MEDIA_HOST_SUFFIXES.some(s => u.hostname.endsWith(s));
  } catch {
    return false;
  }
}

/** Download a message's media (a document) when it is at most `maxBytes`. Returns null when it is bigger. */
export async function downloadWhatsappMedia(creds: GraphCredentials, mediaId: string, maxBytes: number, deps: GraphDeps = {}): Promise<{ data: Buffer; mimeType: string | null } | null> {
  if (!/^\d+$/.test(mediaId)) throw new Error("Invalid media id");
  const info = await graphRequest<WhatsappMediaInfo>(creds, "GET", mediaId, {}, deps);
  if (typeof info.file_size === "number" && info.file_size > maxBytes) return null;
  if (!info.url || !isMetaMediaHost(info.url)) throw new Error("WhatsApp returned a media URL on an unexpected host");
  const doFetch = deps.fetch ?? fetch;
  const res = await withRetry(
    async () => {
      const r = await doFetch(info.url, { headers: { Authorization: `Bearer ${creds.token}` }, redirect: "error" });
      if (r.status >= 500 || r.status === 429) throw new HttpError(`WhatsApp media HTTP ${r.status}`, r.status);
      return r;
    },
    { retries: 2, sleep: deps.sleep }
  );
  if (res.status === 401) throw new WhatsappAuthError();
  if (!res.ok) throw new Error(`WhatsApp media download failed (HTTP ${res.status})`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.byteLength > maxBytes) return null;
  return { data, mimeType: info.mime_type ?? res.headers.get("content-type") };
}

export interface WhatsappTemplate {
  id?: string;
  name: string;
  status?: string;
  language?: string;
  parameter_format?: string;
  components?: Array<{ type?: string; format?: string; text?: string; buttons?: Array<{ type?: string; url?: string; text?: string }> }>;
}

export async function findTemplates(creds: GraphCredentials, wabaId: string, name: string, deps: GraphDeps = {}): Promise<WhatsappTemplate[]> {
  const data = await graphRequest<{ data?: WhatsappTemplate[] }>(
    creds,
    "GET",
    `${wabaId}/message_templates`,
    { query: { name, fields: "id,name,status,language,components,parameter_format", limit: "100" } },
    deps
  );
  return (data.data ?? []).filter(t => t.name === name);
}

export async function sendWhatsappMessage(creds: GraphCredentials, phoneNumberId: string, body: Record<string, unknown>, deps: GraphDeps = {}): Promise<{ messages?: Array<{ id?: string; message_status?: string }>; contacts?: Array<{ input?: string; wa_id?: string }> }> {
  return graphRequest(creds, "POST", `${phoneNumberId}/messages`, { body: { messaging_product: "whatsapp", recipient_type: "individual", ...body } }, deps);
}
