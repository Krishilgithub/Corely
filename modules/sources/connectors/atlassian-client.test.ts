import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.ATLASSIAN_CLIENT_ID = "atl-client";
process.env.ATLASSIAN_CLIENT_SECRET = "atl-secret";

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import {
  ATLASSIAN_TOKEN_URL,
  AtlassianAuthError,
  atlassianAuthorizeUrl,
  atlassianClientForSource,
  fetchAccessibleResources,
  queryDate,
  refreshAtlassianToken,
  sitesForProduct,
} from "./atlassian-client";
import { scopesFor } from "./atlassian-connect";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** Atlassian's token endpoint with single-use (rotating) refresh tokens, plus one API route. */
function fakeAtlassian() {
  const state = {
    valid: new Set<string>(["access-1"]),
    refresh: new Map<string, string>([["refresh-1", "access-2"]]),
    refreshes: 0,
    bodies: [] as Array<Record<string, string>>,
    rateLimitOnce: false,
  };
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === ATLASSIAN_TOKEN_URL) {
      const body = JSON.parse(String(init?.body)) as Record<string, string>;
      state.bodies.push(body);
      const next = state.refresh.get(body.refresh_token);
      if (body.grant_type !== "refresh_token" || !next || body.client_secret !== "atl-secret") return json({ error: "invalid_grant" }, 403);
      state.refreshes++;
      state.refresh.delete(body.refresh_token);
      const newRefresh = `refresh-${state.refreshes + 1}`;
      state.refresh.set(newRefresh, `access-${state.refreshes + 2}`);
      state.valid.add(next);
      return json({ access_token: next, refresh_token: newRefresh, expires_in: 3600, scope: "read:jira-work offline_access" });
    }
    const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
    if (!state.valid.has(token)) return json({ message: "Unauthorized" }, 401);
    if (url.endsWith("/rest/api/3/myself")) {
      if (state.rateLimitOnce) {
        state.rateLimitOnce = false;
        return json({}, 429, { "retry-after": "1" });
      }
      return json({ accountId: "acc-1" });
    }
    if (url.includes("/rest/api/3/issue/404")) return json({ errorMessages: ["Issue does not exist"] }, 404);
    if (url.includes("/rest/api/3/issue/400")) return json({ errorMessages: ["Field 'summary' is required"], errors: { project: "invalid" } }, 400);
    return json({ ok: true, url });
  };
  return { fetch: fetchImpl as typeof fetch, state };
}

describe("Atlassian OAuth helpers", () => {
  it("builds the 3LO consent URL with audience, offline_access and the product's scopes", () => {
    const url = new URL(atlassianAuthorizeUrl({ clientId: "cid", redirectUri: "https://corely.test/api/sources/atlassian/callback", scopes: scopesFor("jira"), state: "st" }));
    expect(url.origin + url.pathname).toBe("https://auth.atlassian.com/authorize");
    expect(url.searchParams.get("audience")).toBe("api.atlassian.com");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("response_type")).toBe("code");
    const scopes = url.searchParams.get("scope")!.split(" ");
    expect(scopes).toEqual(expect.arrayContaining(["offline_access", "read:me", "read:jira-work", "read:jira-user", "manage:jira-webhook", "write:jira-work"]));
    expect(scopes.some(s => s.includes("confluence"))).toBe(false);
    expect(scopesFor("confluence")).toEqual(expect.arrayContaining(["offline_access", "read:page:confluence", "read:space.permission:confluence", "write:page:confluence"]));
  });

  it("keeps only sites whose grant covers the product, merged by cloud id", async () => {
    const fetchImpl = (async () =>
      json([
        { id: "c1", url: "https://acme.atlassian.net/", name: "acme", scopes: ["read:jira-work"] },
        { id: "c1", url: "https://acme.atlassian.net", name: "acme", scopes: ["read:page:confluence"] },
        { id: "c2", url: "https://beta.atlassian.net", name: "beta", scopes: ["read:page:confluence"] },
      ])) as unknown as typeof fetch;
    const sites = await fetchAccessibleResources("tok", { fetch: fetchImpl });
    expect(sites).toHaveLength(2);
    expect(sites[0]).toMatchObject({ id: "c1", url: "https://acme.atlassian.net" });
    expect(sitesForProduct(sites, "jira").map(s => s.id)).toEqual(["c1"]);
    expect(sitesForProduct(sites, "confluence").map(s => s.id)).toEqual(["c1", "c2"]);
  });

  it("formats JQL/CQL cursors in the user's zone, or in UTC with a wide margin", () => {
    expect(queryDate(undefined)).toBe("1970/01/01 00:00");
    expect(queryDate("2026-03-10T12:34:56Z", "UTC")).toBe("2026/03/10 12:29");
    expect(queryDate("2026-03-10T12:34:56Z", "Asia/Kolkata")).toBe("2026/03/10 17:59");
    expect(queryDate("2026-03-10T12:34:56Z", "Not/AZone")).toBe("2026/03/09 21:34");
    expect(queryDate("2026-03-10T12:34:56Z", null)).toBe("2026/03/09 21:34");
  });
});

describeDb("Atlassian client: rotating refresh tokens (Postgres)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  let siblingId: string;
  let otherGrantId: string;
  const sleep = async () => {};

  beforeAll(async () => {
    fx = await createWorkspaceFixture("jira");
    const config = { cloudId: "cloud-1", siteUrl: "https://acme.atlassian.net", atlassianGrantId: "grant-A" };
    await prisma.source.update({
      where: { id: fx.source.id },
      data: { config, accessToken: encrypt("access-1"), refreshToken: encrypt("refresh-1"), tokenExpiry: new Date(Date.now() - 60_000) },
    });
    // Same consent, another site: must receive the rotated pair too.
    siblingId = (
      await prisma.source.create({
        data: { workspaceId: fx.workspace.id, userId: fx.user.id, type: "jira", name: "beta", config: { ...config, cloudId: "cloud-2" }, accessToken: encrypt("access-1"), refreshToken: encrypt("refresh-1") },
      })
    ).id;
    // A different consent: untouched.
    otherGrantId = (
      await prisma.source.create({
        data: { workspaceId: fx.workspace.id, userId: fx.user.id, type: "jira", name: "other", config: { ...config, cloudId: "cloud-3", atlassianGrantId: "grant-B" }, accessToken: encrypt("x"), refreshToken: encrypt("y") },
      })
    ).id;
  });
  afterAll(async () => {
    await deleteWorkspaceFixture(fx.workspace.id);
  });

  it("refreshes an expired token, persists the rotated pair encrypted, and shares it across the grant", async () => {
    const api = fakeAtlassian();
    const client = await atlassianClientForSource(fx.source.id, { fetch: api.fetch, sleep });
    expect(api.state.refreshes).toBe(1);
    expect(api.state.bodies[0]).toMatchObject({ grant_type: "refresh_token", client_id: "atl-client", refresh_token: "refresh-1" });
    expect(client.apiBase).toBe("https://api.atlassian.com/ex/jira/cloud-1");
    expect(await client.json("/rest/api/3/myself")).toEqual({ accountId: "acc-1" });

    const row = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(row.accessToken).not.toContain("access-2");
    expect(decrypt(row.accessToken!)).toBe("access-2");
    expect(decrypt(row.refreshToken!)).toBe("refresh-2");
    expect(row.tokenExpiry!.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);
    const sibling = await prisma.source.findUniqueOrThrow({ where: { id: siblingId } });
    expect(decrypt(sibling.refreshToken!)).toBe("refresh-2");
    const other = await prisma.source.findUniqueOrThrow({ where: { id: otherGrantId } });
    expect(decrypt(other.refreshToken!)).toBe("y");
  });

  it("refreshes once on a 401 and retries; a second rotation is saved again", async () => {
    const api = fakeAtlassian();
    // The DB holds access-2/refresh-2 now; make the fake treat access-2 as expired.
    api.state.refresh = new Map([["refresh-2", "access-3"]]);
    api.state.refreshes = 1;
    const client = await atlassianClientForSource(fx.source.id, { fetch: api.fetch, sleep });
    expect(await client.json("/rest/api/3/myself")).toEqual({ accountId: "acc-1" });
    const row = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(decrypt(row.accessToken!)).toBe("access-3");
    expect(decrypt(row.refreshToken!)).toBe("refresh-3");
  });

  it("retries 429 with Retry-After, returns null for 404 when asked, and surfaces 4xx detail", async () => {
    const api = fakeAtlassian();
    api.state.valid.add("access-3");
    api.state.rateLimitOnce = true;
    const waits: number[] = [];
    const client = await atlassianClientForSource(fx.source.id, { fetch: api.fetch, sleep: async ms => void waits.push(ms) });
    expect(await client.json("/rest/api/3/myself")).toEqual({ accountId: "acc-1" });
    expect(waits).toEqual([1000]);
    expect(await client.jsonOrNull("/rest/api/3/issue/404")).toBeNull();
    await expect(client.json("/rest/api/3/issue/404")).rejects.toMatchObject({ status: 404 });
    await expect(client.json("/rest/api/3/issue/400")).rejects.toThrow(/HTTP 400: Field 'summary' is required; project: invalid/);
  });

  it("a lost refresh race uses the pair the winner saved", async () => {
    const api = fakeAtlassian();
    api.state.refresh = new Map([["refresh-3", "access-4"]]);
    api.state.refreshes = 2;
    // Force the worst interleaving instead of relying on scheduling: the winner exchanges the
    // refresh token first but is held before saving; the loser is then refused (invalid_grant),
    // finds the old pair still stored, waits, and only then is the winner allowed to save.
    let consumed!: () => void;
    const tokenConsumed = new Promise<void>(resolve => (consumed = resolve));
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    const winnerFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const res = await api.fetch(input, init);
      if (String(input) === ATLASSIAN_TOKEN_URL) {
        consumed();
        await gate;
      }
      return res;
    }) as typeof fetch;
    const loserFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === ATLASSIAN_TOKEN_URL) await tokenConsumed;
      return api.fetch(input, init);
    }) as typeof fetch;
    const winner = refreshAtlassianToken(fx.source.id, { fetch: winnerFetch, sleep });
    const loserWaits: number[] = [];
    const loserSleep = async (ms: number) => {
      loserWaits.push(ms);
      release();
      await winner;
    };
    const loser = refreshAtlassianToken(fx.source.id, { fetch: loserFetch, sleep: loserSleep });
    const [a, b] = await Promise.all([winner, loser]);
    expect(loserWaits).toEqual([250]); // saw the old pair once, waited, then found the winner's
    expect(api.state.refreshes).toBe(3); // single-use: only one exchange succeeded
    expect([a, b]).toEqual(["access-4", "access-4"]);
    const row = await prisma.source.findUniqueOrThrow({ where: { id: fx.source.id } });
    expect(decrypt(row.refreshToken!)).toBe("refresh-4");
  });

  it("asks to reconnect when the refresh token is refused", async () => {
    const api = fakeAtlassian();
    api.state.refresh = new Map();
    await prisma.source.update({ where: { id: fx.source.id }, data: { tokenExpiry: new Date(Date.now() - 1000) } });
    await expect(atlassianClientForSource(fx.source.id, { fetch: api.fetch, sleep })).rejects.toBeInstanceOf(AtlassianAuthError);
  });
});
