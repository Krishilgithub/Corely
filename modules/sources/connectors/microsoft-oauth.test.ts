/** Connect/callback flows of the Microsoft 365 connectors (OAuth state, DB and Microsoft endpoints mocked). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const db = vi.hoisted(() => ({
  stateRow: null as null | { provider: string },
  existing: null as null | { id: string; workspaceId: string; config: Record<string, unknown> },
  created: [] as Array<Record<string, unknown>>,
  updated: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    oAuthState: { findUnique: vi.fn(async () => db.stateRow) },
    source: {
      findFirst: vi.fn(async () => db.existing),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        db.created.push(data);
        return { id: "new-src", workspaceId: "ws-1" };
      }),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        db.updated.push(data);
        return { id: db.existing!.id, workspaceId: "ws-1" };
      }),
    },
    user: { findUnique: vi.fn(async () => ({ email: "owner@contoso.test" })) },
    externalIdentity: { findUnique: vi.fn(async () => null), create: vi.fn(async () => ({})), update: vi.fn() },
  },
}));
vi.mock("@/lib/crypto", () => ({ decrypt: (s: string) => s.replace(/^enc:/, ""), encrypt: (s: string) => `enc:${s}` }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth-server", () => ({ requirePermission: vi.fn(async () => ({ id: "user-1", workspaceId: "ws-1" })) }));
vi.mock("@/lib/billing/limits", () => ({ assertWithinLimit: vi.fn(async () => undefined), LimitExceededError: class extends Error {} }));
vi.mock("@/lib/jobs/source-sync", () => ({ enqueueSourceSync: vi.fn(async () => ({ id: "job" })) }));
vi.mock("@/lib/oauth-state", () => {
  const sourcesRedirect = (params: Record<string, string>) =>
    new NextResponse(null, { status: 307, headers: { Location: `/dashboard/sources?${new URLSearchParams(params)}` } });
  return {
    sourcesRedirect,
    beginOAuthConnect: vi.fn(async () => ({ ok: true, state: "state-123", user: { id: "user-1", workspaceId: "ws-1" } })),
    consumeOAuthState: vi.fn(async () => null),
    verifyOAuthCallback: vi.fn(async (params: URLSearchParams, provider: string) =>
      params.get("error")
        ? { ok: false, response: sourcesRedirect({ error: "access_denied", provider }) }
        : { ok: true, code: params.get("code"), userId: "user-1", workspaceId: "ws-1", state: { data: { product: "teams", codeVerifier: "enc:verifier-xyz" } } }
    ),
  };
});

import { beginOAuthConnect } from "@/lib/oauth-state";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { createFetchRouter } from "./microsoft-test-harness";
import { completeMicrosoftCallback, startMicrosoftConnect } from "./microsoft-oauth";

const TEAMS_SCOPES = "https://graph.microsoft.com/Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Read.All ChannelMember.Read.All TeamMember.Read.All Chat.Read ChannelMessage.Send User.Read";
const idToken = (claims: Record<string, unknown>) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
const location = (res: Response) => res.headers.get("location") ?? "";
let router: ReturnType<typeof createFetchRouter>;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.MICROSOFT_CLIENT_ID = "cid";
  process.env.MICROSOFT_CLIENT_SECRET = "secret";
  db.stateRow = { provider: "microsoft_teams" };
  db.existing = null;
  db.created.length = 0;
  db.updated.length = 0;
  router = createFetchRouter();
  vi.stubGlobal("fetch", router.fetch);
});
afterEach(() => vi.unstubAllGlobals());

describe("GET /api/sources/microsoft/connect", () => {
  it("redirects to Microsoft with PKCE and keeps the verifier server-side, encrypted", async () => {
    const res = await startMicrosoftConnect(new NextRequest("https://corely.test/api/sources/microsoft/connect?product=teams"));
    const url = new URL(location(res));
    expect(url.host).toBe("login.microsoftonline.com");
    expect(url.searchParams.get("redirect_uri")).toBe("https://noviant.krishilagrawal.dev/api/sources/microsoft/callback");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toContain("ChannelMessage.Read.All");
    expect(url.searchParams.get("scope")).toContain("offline_access");
    const [provider, extra] = vi.mocked(beginOAuthConnect).mock.calls[0] as unknown as [string, { data: { product: string; codeVerifier: string } }];
    expect(provider).toBe("microsoft_teams");
    expect(extra.data.codeVerifier.startsWith("enc:")).toBe(true);
    expect(url.toString()).not.toContain(extra.data.codeVerifier.slice(4));
  });

  it("refuses unknown products and a server without the app", async () => {
    expect(location(await startMicrosoftConnect(new NextRequest("https://corely.test/api/sources/microsoft/connect?product=excel")))).toContain("error=connect_failed");
    delete process.env.MICROSOFT_CLIENT_SECRET;
    expect(location(await startMicrosoftConnect(new NextRequest("https://corely.test/api/sources/microsoft/connect?product=outlook")))).toContain("error=not_configured");
  });
});

describe("GET /api/sources/microsoft/callback", () => {
  const callback = (query: string) => completeMicrosoftCallback(new NextRequest(`https://corely.test/api/sources/microsoft/callback?${query}`));

  it("explains admin consent when Microsoft refuses for that reason", async () => {
    const res = await callback("error=access_denied&error_description=AADSTS90094%3A+needs+admin+approval&state=state-123");
    expect(location(res)).toContain("error=admin_consent_required");
    expect(location(res)).toContain("provider=microsoft_teams");
  });

  it("exchanges the code with the PKCE verifier, stores the tenant and tokens encrypted, and queues the first sync", async () => {
    router
      .on("POST", "https://login.microsoftonline.com/organizations/oauth2/v2.0/token", {
        access_token: "at",
        refresh_token: "rt",
        expires_in: 3600,
        scope: TEAMS_SCOPES,
        id_token: idToken({ tid: "tenant-42", oid: "oid-1" }),
      })
      .on("GET", "/me?$select", { id: "oid-1", displayName: "Owner", mail: "owner@contoso.test", userPrincipalName: "owner@contoso.test" });
    const res = await callback("code=auth-code&state=state-123");
    expect(location(res)).toContain("connected=microsoft_teams");
    const form = new URLSearchParams(router.calls[0].body as string);
    expect(form.get("code_verifier")).toBe("verifier-xyz");
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(db.created[0]).toMatchObject({
      type: "microsoft_teams",
      accessToken: "enc:at",
      refreshToken: "enc:rt",
      config: expect.objectContaining({ tenantId: "tenant-42", microsoftUserId: "oid-1", email: "owner@contoso.test", notificationSecret: expect.stringMatching(/^enc:/) }),
    });
    expect(enqueueSourceSync).toHaveBeenCalledWith({ id: "new-src", workspaceId: "ws-1" }, "connect");
  });

  it("updates the existing source for the same Microsoft account instead of adding one", async () => {
    db.existing = { id: "old-src", workspaceId: "ws-1", config: { notificationSecret: "enc:keep", siteIds: ["s"] } };
    router
      .on("POST", "https://login.microsoftonline.com/", { access_token: "at2", refresh_token: "rt2", scope: TEAMS_SCOPES, id_token: idToken({ tid: "t" }) })
      .on("GET", "/me?$select", { id: "oid-1", mail: "owner@contoso.test" });
    await callback("code=c&state=state-123");
    expect(db.created).toHaveLength(0);
    expect(db.updated[0]).toMatchObject({ refreshToken: "enc:rt2", config: expect.objectContaining({ notificationSecret: "enc:keep", siteIds: ["s"] }) });
  });

  it("asks for admin consent when an admin-only scope was not granted", async () => {
    router.on("POST", "https://login.microsoftonline.com/", { access_token: "at", refresh_token: "rt", scope: "Chat.Read Team.ReadBasic.All Channel.ReadBasic.All User.Read" });
    expect(location(await callback("code=c&state=state-123"))).toContain("error=admin_consent_required");
    expect(db.created).toHaveLength(0);
  });
});
