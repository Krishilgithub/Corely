import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

process.env.ENCRYPTION_KEYS ||= `t1:${randomBytes(32).toString("base64")}`;
process.env.ATLASSIAN_CLIENT_ID = "atl-client";
process.env.ATLASSIAN_CLIENT_SECRET = "atl-secret";

const verify = vi.fn();
vi.mock("@/lib/oauth-state", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/oauth-state")>();
  return { ...actual, verifyOAuthCallback: (...args: unknown[]) => verify(...args) };
});
const audit = vi.fn(async () => {});
vi.mock("@/lib/audit", () => ({ logAudit: (...args: unknown[]) => audit(...(args as [])) }));
const limit = vi.fn(async () => {});
vi.mock("@/lib/billing/limits", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/billing/limits")>();
  return { ...actual, assertWithinLimit: (...args: unknown[]) => limit(...(args as [])) };
});

import { describeDb } from "@/lib/test-utils";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { createWorkspaceFixture, deleteWorkspaceFixture } from "@/lib/jobs/test-fixtures";
import { LimitExceededError } from "@/lib/billing/limits";
import { completeAtlassianConnect } from "./atlassian-connect";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describeDb("Atlassian OAuth callback (Postgres, network mocked)", () => {
  let fx: Awaited<ReturnType<typeof createWorkspaceFixture>>;
  const account = `acc-${randomUUID()}`;
  let sites: Array<{ id: string; url: string; name: string; scopes: string[] }>;
  const tokenBodies: Array<Record<string, string>> = [];

  beforeAll(async () => {
    fx = await createWorkspaceFixture("notion");
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://auth.atlassian.com/oauth/token") {
        tokenBodies.push(JSON.parse(String(init?.body)));
        return json({ access_token: `at-${tokenBodies.length}`, refresh_token: `rt-${tokenBodies.length}`, expires_in: 3600, scope: "read:jira-work write:jira-work offline_access" });
      }
      if (url.endsWith("/oauth/token/accessible-resources")) return json(sites);
      if (url.endsWith("/me")) return json({ account_id: account, email: "Person@Acme.test", name: "P" });
      return json({}, 404);
    });
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.externalIdentity.deleteMany({ where: { userId: fx.user.id } });
    await deleteWorkspaceFixture(fx.workspace.id);
  });
  beforeEach(() => {
    verify.mockResolvedValue({ ok: true, code: "the-code", userId: fx.user.id, workspaceId: fx.workspace.id, state: { data: { product: "jira" } } });
  });

  const req = () => new NextRequest("http://test/api/sources/atlassian/callback?code=the-code&state=s");
  const location = (res: NextResponse) => res.headers.get("location");
  const jiraSources = () => prisma.source.findMany({ where: { workspaceId: fx.workspace.id, type: "jira" }, orderBy: { createdAt: "asc" } });

  it("creates one source per Jira site with a shared grant, encrypted tokens, identity and a queued sync", async () => {
    sites = [
      { id: "cloud-1", url: "https://acme.atlassian.net", name: "acme", scopes: ["read:jira-work"] },
      { id: "cloud-2", url: "https://beta.atlassian.net", name: "beta", scopes: ["read:jira-work"] },
      { id: "cloud-3", url: "https://wiki.atlassian.net", name: "wiki", scopes: ["read:page:confluence"] },
    ];
    const res = await completeAtlassianConnect(req());
    expect(location(res)).toBe("/dashboard/sources?connected=jira") // two sites: no single setup sheet to open;
    expect(tokenBodies[0]).toMatchObject({ grant_type: "authorization_code", code: "the-code", client_id: "atl-client", redirect_uri: "https://noviant.krishilagrawal.dev/api/sources/atlassian/callback" });
    const rows = await jiraSources();
    expect(rows.map(r => (r.config as { cloudId: string }).cloudId)).toEqual(["cloud-1", "cloud-2"]);
    const grants = new Set(rows.map(r => (r.config as { atlassianGrantId: string }).atlassianGrantId));
    expect(grants.size).toBe(1);
    expect(decrypt(rows[0].refreshToken!)).toBe("rt-1");
    expect(rows[0].accessToken).not.toContain("at-1");
    expect(rows[0].config).toMatchObject({ siteUrl: "https://acme.atlassian.net", atlassianAccountId: account, scope: expect.stringContaining("write:jira-work") });
    expect(await prisma.externalIdentity.findUnique({ where: { provider_externalId: { provider: "atlassian", externalId: account } } })).toMatchObject({ userId: fx.user.id, email: "person@acme.test" });
    expect(await prisma.job.count({ where: { workspaceId: fx.workspace.id, type: "source.sync" } })).toBe(2);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "source.connect" }));
  });

  it("reconnecting updates the same site's source in place", async () => {
    sites = [{ id: "cloud-1", url: "https://acme.atlassian.net", name: "acme", scopes: ["read:jira-work"] }];
    await completeAtlassianConnect(req());
    const rows = await jiraSources();
    expect(rows).toHaveLength(2);
    expect(decrypt(rows[0].refreshToken!)).toBe("rt-2");
    expect(decrypt(rows[1].refreshToken!)).toBe("rt-1");
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "source.reconnect" }));
  });

  it("redirects with clear errors: no site, plan limit, bad state, provider error", async () => {
    sites = [{ id: "cloud-9", url: "https://x.atlassian.net", name: "x", scopes: ["read:page:confluence"] }];
    expect(location(await completeAtlassianConnect(req()))).toBe("/dashboard/sources?error=no_site&provider=jira");

    sites = [{ id: "cloud-new", url: "https://new.atlassian.net", name: "new", scopes: ["read:jira-work"] }];
    limit.mockRejectedValueOnce(new LimitExceededError("sources", 1, "Plan limit reached"));
    expect(location(await completeAtlassianConnect(req()))).toBe("/dashboard/sources?error=plan_limit&provider=jira");

    verify.mockResolvedValueOnce({ ok: true, code: "c", userId: fx.user.id, workspaceId: fx.workspace.id, state: { data: { product: "bitbucket" } } });
    expect(location(await completeAtlassianConnect(req()))).toBe("/dashboard/sources?error=invalid_state&provider=atlassian");

    const denied = NextResponse.redirect("http://test/dashboard/sources?error=access_denied");
    verify.mockResolvedValueOnce({ ok: false, response: denied });
    expect(await completeAtlassianConnect(req())).toBe(denied);
  });
});
