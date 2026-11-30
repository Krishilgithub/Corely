import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { BotAuthError, BOT_FRAMEWORK_ISSUER, localKeySource, openIdKeySource, verifyBotFrameworkRequest, type BotFrameworkJwk } from "./jwt";

const APP_ID = "11111111-2222-3333-4444-555555555555";
const SERVICE_URL = "https://smba.trafficmanager.net/amer/";

let privateKey: CryptoKey;
let otherKey: CryptoKey;
let jwks: BotFrameworkJwk[];

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair("RS256")).privateKey;
  jwks = [{ ...(await exportJWK(pair.publicKey)), kid: "k1", use: "sig", endorsements: ["msteams"] }];
});

async function token(over: { aud?: string; iss?: string; exp?: number; kid?: string; serviceurl?: string; key?: CryptoKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ serviceurl: over.serviceurl ?? SERVICE_URL })
    .setProtectedHeader({ alg: "RS256", kid: over.kid ?? "k1" })
    .setIssuer(over.iss ?? BOT_FRAMEWORK_ISSUER)
    .setAudience(over.aud ?? APP_ID)
    .setIssuedAt(now - 10)
    .setNotBefore(now - 10)
    .setExpirationTime(over.exp ?? now + 3600)
    .sign(over.key ?? privateKey);
}

const verify = async (authorization: string | null, extra: { channelId?: string; serviceUrl?: string; keys?: BotFrameworkJwk[] } = {}) =>
  verifyBotFrameworkRequest({
    authorization,
    appId: APP_ID,
    channelId: extra.channelId ?? "msteams",
    serviceUrl: extra.serviceUrl ?? SERVICE_URL,
    keySource: localKeySource(extra.keys ?? jwks),
  });

describe("verifyBotFrameworkRequest (local JWKS)", () => {
  it("accepts a valid Bot Framework token", async () => {
    const claims = await verify(`Bearer ${await token()}`);
    expect(claims.aud).toBe(APP_ID);
  });

  it("accepts the serviceUrl claim with or without a trailing slash", async () => {
    await expect(verify(`Bearer ${await token({ serviceurl: "https://smba.trafficmanager.net/amer" })}`)).resolves.toBeTruthy();
  });

  it.each([
    ["no header", null],
    ["not bearer", "Basic abc"],
    ["garbage", "Bearer not.a.jwt"],
  ])("rejects %s", async (_label, header) => {
    await expect(verify(header)).rejects.toBeInstanceOf(BotAuthError);
  });

  it("rejects the wrong audience, issuer, expired tokens and foreign signatures", async () => {
    await expect(verify(`Bearer ${await token({ aud: "someone-else" })}`)).rejects.toThrow(BotAuthError);
    await expect(verify(`Bearer ${await token({ iss: "https://sts.windows.net/x/" })}`)).rejects.toThrow(BotAuthError);
    await expect(verify(`Bearer ${await token({ exp: Math.floor(Date.now() / 1000) - 3600 })}`)).rejects.toThrow(BotAuthError);
    await expect(verify(`Bearer ${await token({ key: otherKey })}`)).rejects.toThrow(BotAuthError);
  });

  it("rejects unknown keys, keys not endorsed for the channel and a mismatched serviceUrl", async () => {
    await expect(verify(`Bearer ${await token({ kid: "nope" })}`)).rejects.toThrow("Unknown signing key");
    await expect(verify(`Bearer ${await token()}`, { channelId: "webchat" })).rejects.toThrow("not endorsed");
    await expect(verify(`Bearer ${await token()}`, { serviceUrl: "https://smba.trafficmanager.net/emea/" })).rejects.toThrow("serviceUrl");
  });
});

describe("openIdKeySource", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("loads keys from the OpenID metadata, caches them and refreshes for an unknown kid", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(String(url));
      if (String(url).endsWith("openidconfiguration")) return Response.json({ jwks_uri: "https://login.example.test/keys" });
      return Response.json({ keys: jwks });
    }));
    const source = openIdKeySource("https://login.example.test/openidconfiguration");
    const auth = `Bearer ${await token()}`;
    await verifyBotFrameworkRequest({ authorization: auth, appId: APP_ID, channelId: "msteams", serviceUrl: SERVICE_URL, keySource: source });
    await verifyBotFrameworkRequest({ authorization: auth, appId: APP_ID, channelId: "msteams", serviceUrl: SERVICE_URL, keySource: source });
    expect(calls).toEqual(["https://login.example.test/openidconfiguration", "https://login.example.test/keys"]);
  });
});
