/**
 * Authenticating requests from the Bot Framework (Microsoft Teams → Azure Bot Service → Noviant).
 * https://learn.microsoft.com/azure/bot-service/rest-api/bot-framework-rest-connector-authentication
 *
 * Every activity POSTed to the messaging endpoint carries `Authorization: Bearer <JWT>`:
 *  - signed (RS256) by a key from the Bot Framework OpenID metadata
 *    (https://login.botframework.com/v1/.well-known/openidconfiguration → jwks_uri);
 *  - iss = https://api.botframework.com, aud = our Microsoft App ID, within exp/nbf (5 min skew);
 *  - the signing key must be endorsed for the activity's channel ("msteams");
 *  - the `serviceurl` claim must equal the activity's serviceUrl (where we will send the reply).
 * Keys are cached for 24 hours and refreshed once when an unknown key id shows up.
 */
import { decodeProtectedHeader, importJWK, jwtVerify, type JWK, type JWTPayload } from "jose";
import { fetchWithRetry } from "@/lib/retry";

export const BOT_FRAMEWORK_OPENID_URL = "https://login.botframework.com/v1/.well-known/openidconfiguration";
export const BOT_FRAMEWORK_ISSUER = "https://api.botframework.com";
const CLOCK_TOLERANCE_SEC = 300;
const KEYS_TTL_MS = 24 * 3600_000;
const MIN_REFRESH_MS = 5 * 60_000;

export interface BotFrameworkJwk extends JWK {
  kid?: string;
  endorsements?: string[];
}

/** Where the signing keys come from (the live metadata by default; a local JWKS in tests). */
export interface KeySource {
  getKeys(options?: { refresh?: boolean }): Promise<BotFrameworkJwk[]>;
}

/** Keys from the Bot Framework OpenID metadata, cached. */
export function openIdKeySource(metadataUrl = BOT_FRAMEWORK_OPENID_URL): KeySource {
  let cache: { keys: BotFrameworkJwk[]; at: number } | null = null;
  const getJson = async (url: string) => {
    const res = await fetchWithRetry(url, { headers: { Accept: "application/json" } }, { retries: 2 });
    if (!res.ok) throw new Error(`Bot Framework metadata fetch failed: HTTP ${res.status}`);
    return res.json() as Promise<Record<string, unknown>>;
  };
  return {
    async getKeys(options) {
      const now = Date.now();
      const fresh = cache && now - cache.at < KEYS_TTL_MS;
      const canRefresh = !cache || now - cache.at > MIN_REFRESH_MS;
      if (fresh && !(options?.refresh && canRefresh)) return cache!.keys;
      const meta = await getJson(metadataUrl);
      const jwksUri = typeof meta.jwks_uri === "string" ? meta.jwks_uri : null;
      if (!jwksUri || !jwksUri.startsWith("https://")) throw new Error("Bot Framework metadata has no jwks_uri");
      const jwks = await getJson(jwksUri);
      const keys = Array.isArray(jwks.keys) ? (jwks.keys as BotFrameworkJwk[]) : [];
      cache = { keys, at: now };
      return keys;
    },
  };
}

/** A fixed key set (tests, or a pinned JWKS). */
export function localKeySource(keys: BotFrameworkJwk[]): KeySource {
  return { getKeys: async () => keys };
}

const defaultSource = openIdKeySource();

export class BotAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BotAuthError";
  }
}

function sameServiceUrl(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\/+$/, "");
  return norm(a) === norm(b);
}

/**
 * Verifies the Bot Framework token on an incoming activity. Throws BotAuthError when anything is
 * off; returns the claims otherwise.
 */
export async function verifyBotFrameworkRequest(input: {
  authorization: string | null;
  appId: string;
  channelId: string | null | undefined;
  serviceUrl: string | null | undefined;
  keySource?: KeySource;
}): Promise<JWTPayload> {
  const match = /^Bearer\s+(\S+)$/i.exec(input.authorization?.trim() ?? "");
  if (!match) throw new BotAuthError("Missing bearer token");
  const token = match[1];
  if (!input.appId) throw new BotAuthError("Bot is not configured");
  if (!input.serviceUrl || !input.channelId) throw new BotAuthError("Activity has no serviceUrl or channelId");

  let kid: string | undefined;
  try {
    const header = decodeProtectedHeader(token);
    if (header.alg !== "RS256") throw new BotAuthError("Unexpected token algorithm");
    kid = header.kid;
  } catch (err) {
    if (err instanceof BotAuthError) throw err;
    throw new BotAuthError("Malformed token");
  }
  if (!kid) throw new BotAuthError("Token has no key id");

  const source = input.keySource ?? defaultSource;
  let keys = await source.getKeys();
  let jwk = keys.find((k) => k.kid === kid);
  if (!jwk) {
    keys = await source.getKeys({ refresh: true });
    jwk = keys.find((k) => k.kid === kid);
  }
  if (!jwk) throw new BotAuthError("Unknown signing key");
  // The key must be endorsed for the channel the activity claims to come from.
  if (Array.isArray(jwk.endorsements) && !jwk.endorsements.includes(input.channelId)) {
    throw new BotAuthError("Signing key is not endorsed for this channel");
  }

  let payload: JWTPayload;
  try {
    const key = await importJWK({ ...jwk, alg: "RS256" }, "RS256");
    ({ payload } = await jwtVerify(token, key, {
      issuer: BOT_FRAMEWORK_ISSUER,
      audience: input.appId,
      algorithms: ["RS256"],
      clockTolerance: CLOCK_TOLERANCE_SEC,
      requiredClaims: ["exp"],
    }));
  } catch {
    throw new BotAuthError("Token verification failed");
  }
  const claimed = (payload as Record<string, unknown>).serviceurl ?? (payload as Record<string, unknown>).serviceUrl;
  if (typeof claimed !== "string" || !sameServiceUrl(claimed, input.serviceUrl)) {
    throw new BotAuthError("serviceUrl does not match the token");
  }
  return payload;
}
