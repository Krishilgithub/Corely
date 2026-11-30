/**
 * OpenID Connect sign-in (ENT-07): Okta, Microsoft Entra ID, Google Workspace, Auth0, OneLogin…
 *
 * Flow: authorization code + PKCE (S256), with `state` (CSRF, bound to the browser by the
 * lib/sso/flow.ts cookie) and `nonce` (ties the ID token to this sign-in).
 * The ID token is verified with the IdP's JWKS (jose): signature (asymmetric algorithms only),
 * `iss` = the configured issuer, `aud` contains our client id (and `azp` = client id when there are
 * several audiences), `exp`/`iat`/`nbf` with 60 s of clock tolerance, and `nonce`.
 *
 * Network calls go through fetchWithRetry with one retry: a person is waiting.
 */
import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import { fetchWithRetry } from "@/lib/retry";

export interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  id_token_signing_alg_values_supported?: string[];
  token_endpoint_auth_methods_supported?: string[];
  code_challenge_methods_supported?: string[];
}

export class OidcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OidcError";
  }
}

const ALLOWED_ALGS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"];
const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const discoveryCache = new Map<string, { at: number; doc: OidcDiscovery }>();
const jwksCache = new Map<string, JWTVerifyGetKey>();

/** "https://acme.okta.com/" → "https://acme.okta.com". Refuses anything but https (http on localhost for tests). */
export function normalizeIssuer(issuer: string): string {
  const trimmed = issuer.trim().replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new OidcError("The issuer must be a full URL, like https://your-company.okta.com");
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && process.env.NODE_ENV !== "production")) {
    throw new OidcError("The issuer must start with https://");
  }
  if (url.search || url.hash) throw new OidcError("The issuer can't contain ? or #");
  return trimmed;
}

/** Fetches (and caches for an hour) the IdP's /.well-known/openid-configuration. */
export async function discover(issuer: string, options: { fresh?: boolean } = {}): Promise<OidcDiscovery> {
  const iss = normalizeIssuer(issuer);
  const cached = discoveryCache.get(iss);
  if (!options.fresh && cached && Date.now() - cached.at < DISCOVERY_TTL_MS) return cached.doc;

  let res: Response;
  try {
    res = await fetchWithRetry(`${iss}/.well-known/openid-configuration`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) }, { retries: 1, baseMs: 200 });
  } catch {
    throw new OidcError("Couldn't reach the identity provider's discovery document. Check the issuer URL.");
  }
  if (!res.ok) throw new OidcError(`The identity provider's discovery document answered HTTP ${res.status}. Check the issuer URL.`);
  const doc = (await res.json().catch(() => null)) as Partial<OidcDiscovery> | null;
  if (!doc || typeof doc !== "object") throw new OidcError("The discovery document isn't valid JSON.");
  // OIDC Discovery §4.3: the issuer in the document must be exactly the one we asked for.
  if (typeof doc.issuer !== "string" || doc.issuer.replace(/\/+$/, "") !== iss) {
    throw new OidcError(`The discovery document is for a different issuer (${String(doc.issuer)}). Use exactly that value as the issuer.`);
  }
  for (const key of ["authorization_endpoint", "token_endpoint", "jwks_uri"] as const) {
    if (typeof doc[key] !== "string" || !/^https:\/\//.test(doc[key] as string) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(doc[key] as string)) {
      throw new OidcError(`The discovery document has no valid ${key}.`);
    }
  }
  const full = { ...doc, issuer: doc.issuer } as OidcDiscovery;
  discoveryCache.set(iss, { at: Date.now(), doc: full });
  return full;
}

/** For tests. */
export function clearOidcCaches() {
  discoveryCache.clear();
  jwksCache.clear();
}

function remoteJwks(jwksUri: string): JWTVerifyGetKey {
  let set = jwksCache.get(jwksUri);
  if (!set) {
    set = createRemoteJWKSet(new URL(jwksUri), { timeoutDuration: 8000, cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000 });
    jwksCache.set(jwksUri, set);
  }
  return set;
}

// ── PKCE, state and nonce ──

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function buildAuthorizeUrl(
  discovery: OidcDiscovery,
  params: { clientId: string; redirectUri: string; state: string; nonce: string; codeVerifier: string; loginHint?: string | null }
): string {
  const url = new URL(discovery.authorization_endpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", params.state);
  url.searchParams.set("nonce", params.nonce);
  url.searchParams.set("code_challenge", pkceChallenge(params.codeVerifier));
  url.searchParams.set("code_challenge_method", "S256");
  if (params.loginHint) url.searchParams.set("login_hint", params.loginHint);
  return url.toString();
}

/** Swaps the authorization code for tokens at the token endpoint. Returns the raw ID token. */
export async function exchangeCode(
  discovery: OidcDiscovery,
  params: { clientId: string; clientSecret: string | null; redirectUri: string; code: string; codeVerifier: string }
): Promise<string> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: params.redirectUri,
    code_verifier: params.codeVerifier,
  });
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  const methods = discovery.token_endpoint_auth_methods_supported ?? ["client_secret_basic"];
  if (params.clientSecret) {
    if (methods.includes("client_secret_basic") || !methods.includes("client_secret_post")) {
      // RFC 6749 §2.3.1: form-encode id and secret before base64.
      const basic = Buffer.from(`${encodeURIComponent(params.clientId)}:${encodeURIComponent(params.clientSecret)}`).toString("base64");
      headers.authorization = `Basic ${basic}`;
    } else {
      body.set("client_id", params.clientId);
      body.set("client_secret", params.clientSecret);
    }
  } else {
    body.set("client_id", params.clientId);
  }

  let res: Response;
  try {
    // Not retried: an authorization code is single use.
    res = await fetch(discovery.token_endpoint, { method: "POST", headers, body: body.toString(), signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new OidcError("Couldn't reach the identity provider's token endpoint.");
  }
  const json = (await res.json().catch(() => null)) as { id_token?: unknown; error?: unknown; error_description?: unknown } | null;
  if (!res.ok || !json) {
    const reason = typeof json?.error === "string" ? json.error : `HTTP ${res.status}`;
    throw new OidcError(`The identity provider refused the sign-in code (${reason}). Check the client ID and secret.`);
  }
  if (typeof json.id_token !== "string") throw new OidcError("The identity provider didn't return an ID token. Make sure the app has the openid scope.");
  return json.id_token;
}

export interface OidcIdentity {
  subject: string;
  email: string;
  name: string | null;
  claims: JWTPayload;
}

/**
 * Verifies an ID token and returns who signed in. `getKey` defaults to the IdP's JWKS (tests pass a
 * local key set). Throws OidcError with a message safe to log (no token contents).
 */
export async function verifyIdToken(
  idToken: string,
  expected: { issuer: string; clientId: string; nonce: string; algorithms?: string[] },
  getKey: JWTVerifyGetKey
): Promise<OidcIdentity> {
  const algorithms = (expected.algorithms?.length ? expected.algorithms : ALLOWED_ALGS).filter((a) => ALLOWED_ALGS.includes(a));
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(idToken, getKey, {
      issuer: expected.issuer,
      audience: expected.clientId,
      algorithms,
      clockTolerance: 60,
      requiredClaims: ["iss", "sub", "aud", "exp", "iat"],
    }));
  } catch (err) {
    const code = (err as { code?: string })?.code ?? "invalid";
    throw new OidcError(`The ID token failed verification (${code}).`);
  }
  if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== expected.clientId) {
    throw new OidcError("The ID token was issued to a different client (azp).");
  }
  if (typeof payload.nonce !== "string" || payload.nonce !== expected.nonce) {
    throw new OidcError("The ID token's nonce doesn't match this sign-in.");
  }
  if (typeof payload.sub !== "string" || !payload.sub) throw new OidcError("The ID token has no subject.");
  if (payload.email_verified === false || payload.email_verified === "false") {
    throw new OidcError("The identity provider says this email address isn't verified.");
  }
  // Entra ID may leave out `email`; its preferred_username / upn is the sign-in address.
  const candidates = [payload.email, payload.preferred_username, payload.upn];
  const email = candidates.find((v): v is string => typeof v === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v));
  if (!email) throw new OidcError("The ID token has no email address. Add the email scope/claim to the app.");
  const name =
    typeof payload.name === "string"
      ? payload.name
      : [payload.given_name, payload.family_name].filter((v) => typeof v === "string").join(" ") || null;
  return { subject: payload.sub, email: email.toLowerCase(), name, claims: payload };
}

/** verifyIdToken against the IdP's published keys. */
export async function verifyIdTokenWithDiscovery(
  idToken: string,
  discovery: OidcDiscovery,
  expected: { issuer: string; clientId: string; nonce: string }
): Promise<OidcIdentity> {
  return verifyIdToken(
    idToken,
    { ...expected, algorithms: discovery.id_token_signing_alg_values_supported },
    remoteJwks(discovery.jwks_uri)
  );
}
