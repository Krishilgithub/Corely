/**
 * OIDC ID token validation against a local JWKS (no network), PKCE, authorize URL and discovery checks.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import {
  OidcError,
  buildAuthorizeUrl,
  clearOidcCaches,
  discover,
  normalizeIssuer,
  pkceChallenge,
  verifyIdToken,
} from "./oidc";

const ISSUER = "https://acme.okta.test";
const CLIENT = "client-123";
const NONCE = "nonce-abc";

const good = await generateKeyPair("RS256");
const evil = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(good.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
const jwks = createLocalJWKSet({ keys: [jwk] });

async function token(claims: Record<string, unknown> = {}, opts: { key?: CryptoKey; kid?: string; exp?: number } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ email: "Ada@Acme.test", email_verified: true, name: "Ada", nonce: NONCE, ...claims })
    .setProtectedHeader({ alg: "RS256", kid: opts.kid ?? "k1" })
    .setIssuer((claims.iss as string) ?? ISSUER)
    .setAudience((claims.aud as string | string[]) ?? CLIENT)
    .setSubject("00u-ada")
    .setIssuedAt(now)
    .setExpirationTime(opts.exp ?? now + 300)
    .sign(opts.key ?? good.privateKey);
}

const expected = { issuer: ISSUER, clientId: CLIENT, nonce: NONCE };

describe("verifyIdToken", () => {
  it("accepts a valid token and returns the identity", async () => {
    const id = await verifyIdToken(await token(), expected, jwks);
    expect(id).toMatchObject({ subject: "00u-ada", email: "ada@acme.test", name: "Ada" });
  });

  it("rejects a token signed by another key", async () => {
    await expect(verifyIdToken(await token({}, { key: evil.privateKey }), expected, jwks)).rejects.toBeInstanceOf(OidcError);
  });

  it("rejects the wrong issuer", async () => {
    await expect(verifyIdToken(await token({ iss: "https://evil.test" }), expected, jwks)).rejects.toThrow(/verification/);
  });

  it("rejects the wrong audience", async () => {
    await expect(verifyIdToken(await token({ aud: "someone-else" }), expected, jwks)).rejects.toThrow(/verification/);
  });

  it("rejects several audiences when azp isn't our client", async () => {
    await expect(verifyIdToken(await token({ aud: [CLIENT, "other"], azp: "other" }), expected, jwks)).rejects.toThrow(/azp/);
    await expect(verifyIdToken(await token({ aud: [CLIENT, "other"], azp: CLIENT }), expected, jwks)).resolves.toBeTruthy();
  });

  it("rejects an expired token (beyond the 60 s tolerance)", async () => {
    const past = Math.floor(Date.now() / 1000) - 600;
    await expect(verifyIdToken(await token({}, { exp: past }), expected, jwks)).rejects.toThrow(/verification/);
  });

  it("rejects a wrong or missing nonce", async () => {
    await expect(verifyIdToken(await token({ nonce: "other" }), expected, jwks)).rejects.toThrow(/nonce/);
    await expect(verifyIdToken(await token({ nonce: undefined }), expected, jwks)).rejects.toThrow(/nonce/);
  });

  it("rejects an unverified email and a token without any email", async () => {
    await expect(verifyIdToken(await token({ email_verified: false }), expected, jwks)).rejects.toThrow(/verified/);
    await expect(verifyIdToken(await token({ email: undefined }), expected, jwks)).rejects.toThrow(/email/);
  });

  it("uses Entra's preferred_username when email is absent", async () => {
    const id = await verifyIdToken(await token({ email: undefined, email_verified: undefined, preferred_username: "bob@acme.test" }), expected, jwks);
    expect(id.email).toBe("bob@acme.test");
  });

  it("refuses alg=none and HMAC tokens", async () => {
    const hs = await new SignJWT({ nonce: NONCE, email: "a@acme.test" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(ISSUER)
      .setAudience(CLIENT)
      .setSubject("x")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode("secret-secret-secret-secret-secret"));
    await expect(verifyIdToken(hs, expected, jwks)).rejects.toBeInstanceOf(OidcError);
    const [h, p] = (await token()).split(".");
    const none = `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${p}.`;
    void h;
    await expect(verifyIdToken(none, expected, jwks)).rejects.toBeInstanceOf(OidcError);
  });
});

describe("authorize URL and PKCE", () => {
  it("sends S256 PKCE, state and nonce", () => {
    const url = new URL(
      buildAuthorizeUrl(
        { issuer: ISSUER, authorization_endpoint: `${ISSUER}/oauth2/v1/authorize`, token_endpoint: "x", jwks_uri: "y" },
        { clientId: CLIENT, redirectUri: "https://app.test/cb", state: "st", nonce: "nn", codeVerifier: "verifier-123" }
      )
    );
    expect(url.searchParams.get("code_challenge")).toBe(pkceChallenge("verifier-123"));
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe("st");
    expect(url.searchParams.get("nonce")).toBe("nn");
    expect(url.searchParams.get("scope")).toContain("openid");
  });

  it("matches the RFC 7636 example challenge", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
});

describe("discovery", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearOidcCaches();
  });

  it("requires https issuers", () => {
    expect(() => normalizeIssuer("http://acme.okta.com")).toThrow(OidcError);
    expect(normalizeIssuer("https://acme.okta.com/")).toBe("https://acme.okta.com");
  });

  it("refuses a discovery document for a different issuer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ issuer: "https://evil.test", authorization_endpoint: "https://evil.test/a", token_endpoint: "https://evil.test/t", jwks_uri: "https://evil.test/k" })));
    await expect(discover(ISSUER)).rejects.toThrow(/different issuer/);
  });

  it("accepts a matching document", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/a`, token_endpoint: `${ISSUER}/t`, jwks_uri: `${ISSUER}/k` })));
    const doc = await discover(ISSUER);
    expect(doc.jwks_uri).toBe(`${ISSUER}/k`);
  });
});
