/**
 * Talking back to Microsoft Teams through the Bot Connector REST API.
 * https://learn.microsoft.com/azure/bot-service/rest-api/bot-framework-rest-connector-api-reference
 *
 *  - Token: OAuth client credentials against Microsoft Entra (the Azure Bot's app id + secret),
 *    scope https://api.botframework.com/.default. Single-tenant bots use their own tenant
 *    (MICROSOFT_APP_TENANT_ID); multi-tenant ones use "botframework.com". Cached until 5 min
 *    before expiry.
 *  - Replies: POST {serviceUrl}/v3/conversations/{conversationId}/activities/{activityId}.
 *  - Who is asking: GET {serviceUrl}/v3/conversations/{conversationId}/members/{userId}
 *    (Teams returns email, userPrincipalName and the Entra object id).
 * The serviceUrl comes from an activity whose JWT already vouched for it, and must also be a
 * Microsoft host (no request to arbitrary URLs).
 */
import { fetchWithRetry, HttpError } from "@/lib/retry";
import type { TeamsBotEnv } from "../settings";

const TOKEN_SCOPE = "https://api.botframework.com/.default";
const SERVICE_HOST_SUFFIXES = [
  "botframework.com",
  "trafficmanager.net",
  "teams.microsoft.com",
  "teams.microsoft.us",
  "botframework.us",
  "botframework.azure.us",
  "infra.gov.teams.microsoft.us",
];

/** True for an https URL on a Bot Framework / Teams host. */
export function isAllowedServiceUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 512) return false;
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    return SERVICE_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

function joinUrl(serviceUrl: string, path: string): string {
  return `${serviceUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

let tokenCache: { key: string; token: string; expiresAt: number } | null = null;

/** Tests only. */
export function clearTeamsTokenCache(): void {
  tokenCache = null;
}

/** An access token for the Bot Connector API. Throws with a clear message when Entra refuses. */
export async function getBotConnectorToken(env: TeamsBotEnv, now = Date.now()): Promise<string> {
  const key = `${env.appId}:${env.appTenantId ?? ""}`;
  if (tokenCache && tokenCache.key === key && tokenCache.expiresAt - 5 * 60_000 > now) return tokenCache.token;
  const tenant = env.appTenantId || "botframework.com";
  const res = await fetchWithRetry(
    `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: env.appId,
        client_secret: env.appPassword,
        scope: TOKEN_SCOPE,
      }).toString(),
    },
    { retries: 2 }
  );
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !body.access_token) {
    // Entra's error code only (e.g. invalid_client); never the response body, which can echo input.
    throw new HttpError(`Microsoft Entra refused the bot credentials (${body.error ?? `HTTP ${res.status}`}). Check MICROSOFT_APP_ID, MICROSOFT_APP_PASSWORD and MICROSOFT_APP_TENANT_ID.`, res.status || 401);
  }
  tokenCache = { key, token: body.access_token, expiresAt: now + Math.max(60, Number(body.expires_in) || 3600) * 1000 };
  return body.access_token;
}

async function connectorFetch<T>(env: TeamsBotEnv, serviceUrl: string, path: string, init: { method: "GET" | "POST"; body?: unknown }): Promise<T> {
  if (!isAllowedServiceUrl(serviceUrl)) throw new Error("Refusing to call a non-Microsoft serviceUrl");
  const token = await getBotConnectorToken(env);
  const res = await fetchWithRetry(
    joinUrl(serviceUrl, path),
    {
      method: init.method,
      headers: { Authorization: `Bearer ${token}`, ...(init.body !== undefined ? { "Content-Type": "application/json; charset=utf-8" } : {}) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    },
    { retries: 2, maxRetryAfterMs: 10_000 }
  );
  if (!res.ok) throw new HttpError(`Bot Connector ${init.method} failed: HTTP ${res.status}`, res.status);
  const text = await res.text();
  return (text ? JSON.parse(text) : {}) as T;
}

export interface TeamsMember {
  id: string;
  name?: string;
  aadObjectId?: string;
  email?: string;
  userPrincipalName?: string;
  tenantId?: string;
}

export async function getTeamsMember(env: TeamsBotEnv, serviceUrl: string, conversationId: string, userId: string): Promise<TeamsMember> {
  return connectorFetch<TeamsMember>(env, serviceUrl, `v3/conversations/${encodeURIComponent(conversationId)}/members/${encodeURIComponent(userId)}`, {
    method: "GET",
  });
}

export interface OutgoingActivity {
  type: "message" | "typing";
  text?: string;
  textFormat?: "markdown" | "plain";
  attachments?: Array<{ contentType: string; content: unknown }>;
}

/** Reply to an activity (in its thread for channel messages). */
export async function replyToActivity(
  env: TeamsBotEnv,
  input: { serviceUrl: string; conversationId: string; activityId: string; activity: OutgoingActivity }
): Promise<{ id?: string }> {
  return connectorFetch<{ id?: string }>(
    env,
    input.serviceUrl,
    `v3/conversations/${encodeURIComponent(input.conversationId)}/activities/${encodeURIComponent(input.activityId)}`,
    { method: "POST", body: { ...input.activity, replyToId: input.activityId } }
  );
}
