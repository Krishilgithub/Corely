/** HubSpot and Salesforce connect/callback routes: PKCE + state, scopes, token exchange, source + identity + first sync. */
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { NextRequest } from "next/server";

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.SALESFORCE_CLIENT_ID = "sf-client";
process.env.SALESFORCE_CLIENT_SECRET = "sf-secret";
process.env.HUBSPOT_CLIENT_ID = "hs-client";
process.env.HUBSPOT_CLIENT_SECRET = "hs-secret";
delete process.env.SALESFORCE_LOGIN_URL;
delete process.env.SALESFORCE_API_VERSION;

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

import { describeDb } from "@/lib/test-utils";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ORG = "00D000000000001AAA";

describeDb("CRM OAuth routes (Postgres, providers mocked)", async () => {
  const { prisma } = await import("@/lib/db");
  const { decrypt } = await import("@/lib/crypto");
  const { sha256 } = await import("@/lib/rate-limit");
  const { createAccessFixture, actAs } = await import("@/lib/test-access-fixtures");
  const sfConnect = (await import("./connect/route")).GET;
  const sfCallback = (await import("./callback/route")).GET;
  const hsConnect = (await import("../hubspot/connect/route")).GET;
  const hsCallback = (await import("../hubspot/callback/route")).GET;
  let fx: Awaited<ReturnType<typeof createAccessFixture>>;

  beforeAll(async () => {
    fx = await createAccessFixture();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  afterAll(async () => {
    await prisma.job.deleteMany({ where: { workspaceId: fx.workspace.id } });
    await prisma.externalIdentity.deleteMany({ where: { userId: fx.users.admin.id } });
    await fx.cleanup();
  });

  const stateFrom = (location: string) => new URL(location).searchParams.get("state")!;

  it("Salesforce connect sends a S256 challenge and keeps the verifier encrypted in the state", async () => {
    actAs(fx.users.admin);
    const res = await sfConnect(new NextRequest("http://test/api/sources/salesforce/connect"));
    expect(res.status).toBe(307);
    const url = new URL(res.headers.get("location")!);
    expect(url.origin + url.pathname).toBe("https://login.salesforce.com/services/oauth2/authorize");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toBe("api refresh_token");
    expect(url.searchParams.get("redirect_uri")).toMatch(/\/api\/sources\/salesforce\/callback$/);
    const row = await prisma.oAuthState.findUniqueOrThrow({ where: { stateHash: sha256(stateFrom(url.toString())) } });
    const data = row.data as { pkce: string; loginUrl: string };
    expect(data.pkce).not.toMatch(/^[A-Za-z0-9_-]{64}$/); // stored encrypted
    expect(createHash("sha256").update(decrypt(data.pkce)).digest("base64url")).toBe(url.searchParams.get("code_challenge"));

    const sandbox = await sfConnect(new NextRequest("http://test/api/sources/salesforce/connect?environment=sandbox"));
    expect(sandbox.headers.get("location")).toMatch(/^https:\/\/test\.salesforce\.com\/services\/oauth2\/authorize/);

    actAs(fx.users.viewer); // no sources:write
    const denied = await sfConnect(new NextRequest("http://test/api/sources/salesforce/connect"));
    expect(denied.headers.get("location")).toContain("error=forbidden");
  });

  it("Salesforce callback exchanges the code with the verifier and creates a polling source", async () => {
    actAs(fx.users.admin);
    const start = await sfConnect(new NextRequest("http://test/api/sources/salesforce/connect"));
    const state = stateFrom(start.headers.get("location")!);
    const challenge = new URL(start.headers.get("location")!).searchParams.get("code_challenge");
    const id = `https://login.salesforce.com/id/${ORG}/005000000000001AAA`;
    const issued_at = "1764000000000";
    const fetch = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url === "https://login.salesforce.com/services/oauth2/token") {
        return json({ access_token: "sf-access", refresh_token: "sf-refresh", instance_url: "https://acme.my.salesforce.com", id, issued_at, signature: createHmac("sha256", "sf-secret").update(`${id}${issued_at}`).digest("base64"), scope: "api refresh_token" });
      }
      if (url === id) return json({ user_id: "005000000000001AAA", organization_id: ORG, email: "Admin@Acme.test" });
      if (url.startsWith("https://acme.my.salesforce.com/services/data/")) return json({ records: [{ Name: "Acme Corp" }] });
      return json({}, 404);
    });
    vi.stubGlobal("fetch", fetch);
    const res = await sfCallback(new NextRequest(`http://test/api/sources/salesforce/callback?code=abc&state=${state}`));
    expect(res.headers.get("location")).toMatch(/^\/dashboard\/sources\?connected=salesforce&sourceId=[0-9a-f-]{36}$/);
    const body = new URLSearchParams(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(createHash("sha256").update(body.get("code_verifier")!).digest("base64url")).toBe(challenge);

    const source = await prisma.source.findFirstOrThrow({ where: { workspaceId: fx.workspace.id, type: "salesforce" } });
    expect(source.name).toBe("Acme Corp");
    expect(source.syncIntervalMinutes).toBe(30);
    expect(decrypt(source.refreshToken!)).toBe("sf-refresh");
    expect(source.config).toMatchObject({ salesforceOrgId: ORG, instanceUrl: "https://acme.my.salesforce.com", loginUrl: "https://login.salesforce.com" });
    const identity = await prisma.externalIdentity.findUniqueOrThrow({ where: { provider_externalId: { provider: "salesforce", externalId: `${ORG}:005000000000001AAA` } } });
    expect(identity).toMatchObject({ userId: fx.users.admin.id, email: "admin@acme.test" });
    expect(await prisma.job.count({ where: { workspaceId: fx.workspace.id, type: "source.sync", payload: { path: ["sourceId"], equals: source.id } } })).toBe(1);

    // The state is single use.
    const replay = await sfCallback(new NextRequest(`http://test/api/sources/salesforce/callback?code=abc&state=${state}`));
    expect(replay.headers.get("location")).toContain("error=invalid_state");
  });

  it("a forged token response is refused", async () => {
    actAs(fx.users.admin);
    const start = await sfConnect(new NextRequest("http://test/api/sources/salesforce/connect"));
    vi.stubGlobal("fetch", vi.fn(async () => json({ access_token: "x", instance_url: "https://acme.my.salesforce.com", id: "https://login.salesforce.com/id/a/b", issued_at: "1", signature: "forged" })));
    const res = await sfCallback(new NextRequest(`http://test/api/sources/salesforce/callback?code=abc&state=${stateFrom(start.headers.get("location")!)}`));
    expect(res.headers.get("location")).toContain("error=token_exchange_failed");
  });

  it("HubSpot connect asks for read + write scopes, and the callback stores the portal and identity", async () => {
    actAs(fx.users.admin);
    const start = await hsConnect();
    const url = new URL(start.headers.get("location")!);
    expect(url.origin + url.pathname).toBe("https://app.hubspot.com/oauth/authorize");
    const scopes = url.searchParams.get("scope")!.split(" ");
    expect(scopes).toEqual(expect.arrayContaining(["oauth", "crm.objects.deals.read", "crm.objects.owners.read", "crm.objects.contacts.write", "crm.objects.deals.write"]));
    expect(url.searchParams.get("optional_scope")).toBe("tickets sales-email-read");

    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const u = String(input);
      if (u === "https://api.hubapi.com/oauth/v1/token") return json({ access_token: "hs-access", refresh_token: "hs-refresh", expires_in: 1800 });
      if (u.startsWith("https://api.hubapi.com/oauth/v1/access-tokens/")) return json({ hub_id: 777, hub_domain: "acme.com", user: "Admin@Acme.test", user_id: 501, scopes: ["oauth", "crm.objects.deals.read", "tickets"] });
      return json({}, 404);
    }));
    const res = await hsCallback(new NextRequest(`http://test/api/sources/hubspot/callback?code=abc&state=${url.searchParams.get("state")}`));
    expect(res.headers.get("location")).toMatch(/^\/dashboard\/sources\?connected=hubspot&sourceId=[0-9a-f-]{36}$/);
    const source = await prisma.source.findFirstOrThrow({ where: { workspaceId: fx.workspace.id, type: "hubspot" } });
    expect(source.config).toMatchObject({ hubspotPortalId: "777", scopes: ["oauth", "crm.objects.deals.read", "tickets"] });
    expect(decrypt(source.accessToken!)).toBe("hs-access");
    expect(source.tokenExpiry!.getTime()).toBeGreaterThan(Date.now() + 25 * 60_000);
    expect(await prisma.externalIdentity.findUnique({ where: { provider_externalId: { provider: "hubspot", externalId: "501" } } })).toMatchObject({ userId: fx.users.admin.id, email: "admin@acme.test" });

    // Reconnecting the same portal updates the same source.
    const again = new URL((await hsConnect()).headers.get("location")!);
    await hsCallback(new NextRequest(`http://test/api/sources/hubspot/callback?code=abc&state=${again.searchParams.get("state")}`));
    expect(await prisma.source.count({ where: { workspaceId: fx.workspace.id, type: "hubspot" } })).toBe(1);
  });
});
