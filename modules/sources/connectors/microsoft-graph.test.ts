import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => ({ prisma: (await import("./microsoft-test-harness")).fakeDb.prisma }));
vi.mock("@/lib/crypto", () => ({ decrypt: (s: string) => s.replace(/^enc:/, ""), encrypt: (s: string) => `enc:${s}` }));

import { createFetchRouter, fakeDb, json, msSource, resetFakeDb } from "./microsoft-test-harness";
import {
  accountEmail,
  buildAuthorizeUrl,
  DeltaExpiredError,
  GraphClient,
  GraphError,
  graphClientForSource,
  hasAllScopes,
  htmlToText,
  isAdminConsentDescription,
  MicrosoftAdminConsentError,
  MicrosoftReconnectError,
  missingScopes,
  newPkce,
  normalizeScopes,
  pkceChallenge,
  productScopes,
  upsertMicrosoftIdentity,
} from "./microsoft-graph";

const noSleep = async () => undefined;

beforeEach(() => {
  resetFakeDb();
  vi.clearAllMocks();
  process.env.MICROSOFT_CLIENT_ID = "client-id";
  process.env.MICROSOFT_CLIENT_SECRET = "client-secret";
  delete process.env.MICROSOFT_AUTH_TENANT;
  delete process.env.MICROSOFT_EXPAND_GROUPS;
});

describe("scopes, PKCE and the authorize URL", () => {
  it("asks for offline_access and each product's scopes", () => {
    expect(productScopes("outlook")).toEqual(expect.arrayContaining(["offline_access", "User.Read", "Mail.Read", "Mail.Send"]));
    expect(productScopes("teams")).toEqual(expect.arrayContaining(["ChannelMessage.Read.All", "Chat.Read", "ChannelMessage.Send"]));
    expect(productScopes("onedrive")).not.toContain("GroupMember.Read.All");
    process.env.MICROSOFT_EXPAND_GROUPS = "true";
    expect(productScopes("onedrive")).toContain("GroupMember.Read.All");
  });

  it("normalizes granted scopes and finds missing ones", () => {
    const granted = "https://graph.microsoft.com/Mail.Read User.Read openid profile";
    expect(normalizeScopes(granted)).toEqual(["mail.read", "user.read", "openid", "profile"]);
    expect(hasAllScopes(granted, ["Mail.Read"])).toBe(true);
    expect(missingScopes("Chat.Read", ["Chat.Read", "ChannelMessage.Read.All"])).toEqual(["ChannelMessage.Read.All"]);
  });

  it("builds a v2 authorize URL with S256 PKCE", () => {
    const { verifier, challenge } = newPkce();
    expect(verifier).toMatch(/^[\w-]{43,128}$/); // RFC 7636: 43–128 unreserved characters
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(pkceChallenge(verifier)).toMatch(/^[\w-]{43}$/); // S256, base64url without padding
    const url = new URL(buildAuthorizeUrl({ clientId: "cid", redirectUri: "https://app.test/api/sources/microsoft/callback", scopes: ["openid", "Mail.Read"], state: "st", codeChallenge: "ch" }));
    expect(url.origin + url.pathname).toBe("https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "cid",
      response_type: "code",
      scope: "openid Mail.Read",
      state: "st",
      code_challenge: "ch",
      code_challenge_method: "S256",
    });
  });

  it("recognises admin-consent errors", () => {
    expect(isAdminConsentDescription("AADSTS90094: The grant requires admin permission.")).toBe(true);
    expect(isAdminConsentDescription("AADSTS65001: The user or administrator has not consented")).toBe(true);
    expect(isAdminConsentDescription("AADSTS50126: Invalid username or password")).toBe(false);
  });

  it("does not take a guest UPN as an email", () => {
    expect(accountEmail({ mail: null, userPrincipalName: "ana_contoso.com#EXT#@fabrikam.onmicrosoft.com" })).toBeNull();
    expect(accountEmail({ mail: "Ana@Contoso.com", userPrincipalName: "x" })).toBe("ana@contoso.com");
  });

  it("turns Teams/Outlook HTML into text", () => {
    expect(htmlToText('<p>Hi <at id="0">Ana</at>,</p><div>see&nbsp;&lt;spec&gt; &#8212; ok<br>bye</div>')).toBe("Hi Ana,\nsee <spec> — ok\nbye");
  });
});

describe("GraphClient", () => {
  it("follows @odata.nextLink pages and only calls Graph hosts", async () => {
    const r = createFetchRouter()
      .on("GET", "/me/items?x=1", { value: [{ id: 1 }], "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/items?page=2" })
      .on("GET", "/me/items?page=2", { value: [{ id: 2 }] });
    const client = new GraphClient({ getToken: async () => "tok", fetch: r.fetch, sleep: noSleep });
    expect(await client.collect<{ id: number }>("/me/items?x=1")).toEqual([{ id: 1 }, { id: 2 }]);
    expect(r.calls[0].headers.authorization).toBe("Bearer tok");
    expect(() => GraphClient.url("https://evil.example/steal")).toThrow(GraphError);
  });

  it("retries 429 honouring Retry-After, then succeeds", async () => {
    const sleeps: number[] = [];
    const r = createFetchRouter()
      .on("GET", "/me", () => json({ error: { code: "TooManyRequests", message: "slow down" } }, 429, { "retry-after": "2" }), { once: true })
      .on("GET", "/me", { id: "me" });
    const client = new GraphClient({ getToken: async () => "tok", fetch: r.fetch, sleep: async ms => void sleeps.push(ms) });
    expect(await client.get("/me")).toEqual({ id: "me" });
    expect(sleeps).toEqual([2000]);
  });

  it("refreshes once on 401", async () => {
    let token = "old";
    const r = createFetchRouter()
      .on("GET", "/me", (c: { headers: Record<string, string> }) => (c.headers.authorization === "Bearer old" ? json({ error: { code: "InvalidAuthenticationToken" } }, 401) : json({ id: "me" })));
    const refresh = vi.fn(async () => (token = "new"));
    const client = new GraphClient({ getToken: async () => token, refreshToken: refresh, fetch: r.fetch, sleep: noSleep });
    expect(await client.get("/me")).toEqual({ id: "me" });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("walks delta pages to the deltaLink and maps 410 to DeltaExpiredError", async () => {
    const r = createFetchRouter()
      .on("GET", "/drives/d/root/delta", { value: [{ id: "a" }], "@odata.nextLink": "https://graph.microsoft.com/v1.0/drives/d/root/delta?token=2" }, { once: true })
      .on("GET", "/drives/d/root/delta?token=2", { value: [{ id: "b", deleted: {} }], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/drives/d/root/delta?token=3" })
      .on("GET", "/drives/d/root/delta?token=old", () => json({ error: { code: "resyncRequired", message: "Resync" } }, 410));
    const client = new GraphClient({ getToken: async () => "tok", fetch: r.fetch, sleep: noSleep });
    const seen: string[] = [];
    const link = await client.delta<{ id: string }>("/drives/d/root/delta", async items => void seen.push(...items.map(i => i.id)));
    expect(seen).toEqual(["a", "b"]);
    expect(link).toBe("https://graph.microsoft.com/v1.0/drives/d/root/delta?token=3");
    await expect(client.delta("/drives/d/root/delta?token=old", async () => undefined)).rejects.toBeInstanceOf(DeltaExpiredError);
  });

  it("batches 20 requests per call and retries throttled items", async () => {
    let calls = 0;
    const r = createFetchRouter().on("POST", "/$batch", (c: { body: { requests: Array<{ id: string }> } }) => {
      calls++;
      return json({
        responses: c.body.requests.map(req =>
          req.id === "3" && calls === 1 ? { id: req.id, status: 429, headers: { "Retry-After": "1" } } : { id: req.id, status: 200, body: { echo: req.id } }
        ),
      });
    });
    const client = new GraphClient({ getToken: async () => "tok", fetch: r.fetch, sleep: noSleep });
    const reqs = Array.from({ length: 25 }, (_, i) => ({ id: String(i), method: "GET" as const, url: `/x/${i}` }));
    const out = await client.batch(reqs);
    expect(out.size).toBe(25);
    expect(out.get("3")).toMatchObject({ status: 200, body: { echo: "3" } });
    expect(r.calls[0].body).toMatchObject({ requests: expect.any(Array) });
    expect((r.calls[0].body as { requests: unknown[] }).requests).toHaveLength(20);
  });

  it("follows a download redirect without sending the bearer token", async () => {
    const r = createFetchRouter()
      .on("GET", "/drives/d/items/i/content", () => new Response(null, { status: 302, headers: { location: "https://contoso.sharepoint.com/download?sig=1" } }))
      .on("GET", "https://contoso.sharepoint.com/download", () => new Response("hello", { status: 200 }));
    const client = new GraphClient({ getToken: async () => "tok", fetch: r.fetch, sleep: noSleep });
    expect((await client.download("/drives/d/items/i/content", 1000)).toString()).toBe("hello");
    expect(r.calls[1].headers.authorization).toBeUndefined();
    await expect(client.download("/drives/d/items/i/content", 2)).rejects.toMatchObject({ status: 413 });
  });
});

describe("graphClientForSource (token refresh)", () => {
  it("refreshes an expired token against the user's tenant and saves the rotated refresh token", async () => {
    const source = msSource("microsoft_outlook", { accessToken: "enc:stale", refreshToken: "enc:rt-1", tokenExpiry: new Date(Date.now() - 1000), config: { tenantId: "tid-9", scopes: ["mail.read", "user.read"] } });
    fakeDb.state.source = { ...source };
    const r = createFetchRouter()
      .on("POST", "https://login.microsoftonline.com/tid-9/oauth2/v2.0/token", { access_token: "fresh", refresh_token: "rt-2", expires_in: 3600 })
      .on("GET", "/me", { id: "me" });
    const client = await graphClientForSource(source, { fetch: r.fetch, sleep: noSleep });
    await client.get("/me");
    const form = new URLSearchParams(r.calls[0].body as string);
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe("rt-1");
    expect(form.get("scope")).toContain("offline_access");
    expect(r.calls[1].headers.authorization).toBe("Bearer fresh");
    expect(fakeDb.state.source).toMatchObject({ accessToken: "enc:fresh", refreshToken: "enc:rt-2" });
  });

  it("turns invalid_grant into a reconnect error and admin-consent loss into the admin message", async () => {
    const source = msSource("microsoft_teams", { tokenExpiry: new Date(0) });
    fakeDb.state.source = { ...source };
    const revoked = createFetchRouter().on("POST", "https://login.microsoftonline.com/", () => json({ error: "invalid_grant", error_description: "AADSTS70000: revoked" }, 400));
    await expect((await graphClientForSource(source, { fetch: revoked.fetch, sleep: noSleep })).get("/me")).rejects.toBeInstanceOf(MicrosoftReconnectError);
    const consent = createFetchRouter().on("POST", "https://login.microsoftonline.com/", () => json({ error: "invalid_grant", error_description: "AADSTS65001: admin approval required" }, 400));
    await expect((await graphClientForSource(source, { fetch: consent.fetch, sleep: noSleep })).get("/me")).rejects.toBeInstanceOf(MicrosoftAdminConsentError);
  });
});

describe("upsertMicrosoftIdentity", () => {
  it("stores the Entra id, and the email only when it is proven", async () => {
    await upsertMicrosoftIdentity("user-1", { id: "oid-1", email: "ceo@victim.test" }, { emailVerified: false });
    expect(fakeDb.state.identities[0]).toMatchObject({ provider: "microsoft", externalId: "oid-1", email: null });
    await upsertMicrosoftIdentity("user-1", { id: "oid-1", email: "owner@contoso.test" }, { emailVerified: false });
    expect(fakeDb.state.identities[0].email).toBe("owner@contoso.test");
    expect(await upsertMicrosoftIdentity("user-2", { id: "oid-1", email: null }, { emailVerified: true })).toBe("conflict");
  });
});
