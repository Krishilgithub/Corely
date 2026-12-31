/**
 * SSO end to end (OIDC with a mocked IdP), JIT provisioning, verified-domain rules, SSO
 * enforcement of password sign-in (with the break-glass admin), and DNS TXT domain checks.
 * DB test: run against corely_test.
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { randomUUID } from "crypto";
import bcrypt from "bcryptjs";
import { NextRequest } from "next/server";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { describeDb } from "@/lib/test-utils";

vi.hoisted(() => {
  process.env.ENCRYPTION_KEYS = `t1:${Buffer.alloc(32, 9).toString("base64")}`;
});
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string | { name: string }) => void jar.delete(typeof name === "string" ? name : name.name),
  }),
}));

const { prisma } = await import("@/lib/db");
const { encrypt } = await import("@/lib/crypto");
const { auth } = await import("@/lib/auth-server");
const { SSO_FLOW_COOKIE } = await import("./flow");
const { clearOidcCaches } = await import("./oidc");
const { provisionSsoUser, SsoProvisionError } = await import("./provision");
const { checkDomainTxt, normalizeDomain, emailDomain } = await import("./domains");
const start = await import("@/app/api/auth/sso/start/route");
const callback = await import("@/app/api/auth/sso/oidc/callback/route");
const login = await import("@/app/api/auth/login/route");

const tag = randomUUID().slice(0, 8);
const domain = `acme-${tag}.test`;
const ISSUER = `https://idp-${tag}.test`;
const PASSWORD = "Sso-Password-55";
let ws = "";
let other = "";
let viewerRole = "";
let adminRole = "";
let connectionId = "";

const keys = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(keys.publicKey)), kid: "k1", alg: "RS256" };

/** A fake IdP: discovery, JWKS and a token endpoint that returns an ID token for `email`. */
function mockIdp(email: string, nonceFrom: () => string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/keys`, code_challenge_methods_supported: ["S256"] });
      }
      if (url === `${ISSUER}/keys`) return Response.json({ keys: [jwk] });
      if (url === `${ISSUER}/token`) {
        const id_token = await new SignJWT({ email, email_verified: true, name: "Sam Sso", nonce: nonceFrom() })
          .setProtectedHeader({ alg: "RS256", kid: "k1" })
          .setIssuer(ISSUER)
          .setAudience("client-1")
          .setSubject(`sub-${email}`)
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(keys.privateKey);
        return Response.json({ id_token, access_token: "x", token_type: "Bearer" });
      }
      return new Response("not found", { status: 404 });
    })
  );
}

const get = (url: string) => new NextRequest(`http://localhost${url}`, { headers: { "x-forwarded-for": `192.0.2.${Math.floor(Math.random() * 200)}`, "user-agent": "vitest" } });

/** Runs start → (IdP) → callback and returns the callback's redirect. */
async function ssoSignIn(email: string) {
  jar.clear();
  let nonce = "";
  mockIdp(email, () => nonce);
  const s = await start.GET(get(`/api/auth/sso/start?email=${encodeURIComponent(email)}&next=/dashboard/projects`));
  const authorize = new URL(s.headers.get("location")!);
  expect(authorize.origin).toBe(ISSUER);
  nonce = authorize.searchParams.get("nonce")!;
  const state = authorize.searchParams.get("state")!;
  const cb = await callback.GET(get(`/api/auth/sso/oidc/callback?code=abc&state=${encodeURIComponent(state)}`));
  return { location: cb.headers.get("location")!, state };
}

describeDb("SSO sign-in, provisioning and enforcement", () => {
  beforeAll(async () => {
    ws = (await prisma.workspace.create({ data: { name: `B5 sso ${tag}`, slug: `b5-sso-${tag}` } })).id;
    other = (await prisma.workspace.create({ data: { name: `B5 sso other ${tag}`, slug: `b5-sso-o-${tag}` } })).id;
    const all = ["memory:read", "memory:write", "insights:read", "insights:write", "teams:read", "teams:manage", "sources:read", "sources:write", "sources:manage", "projects:read", "projects:manage", "settings:manage", "members:manage", "audit:read", "apikeys:manage", "billing:manage"];
    adminRole = (await prisma.workspaceRole.create({ data: { workspaceId: ws, name: "Admin", permissions: all } })).id;
    viewerRole = (await prisma.workspaceRole.create({ data: { workspaceId: ws, name: "Viewer", permissions: ["memory:read"] } })).id;
    await prisma.verifiedDomain.create({ data: { workspaceId: ws, domain, verificationToken: "t", verifiedAt: new Date() } });
    connectionId = (
      await prisma.ssoConnection.create({
        data: { workspaceId: ws, type: "oidc", name: "Okta", enabled: true, issuer: ISSUER, clientId: "client-1", clientSecretEnc: encrypt("secret-1"), defaultRoleId: viewerRole },
      })
    ).id;
    const hash = await bcrypt.hash(PASSWORD, 4);
    await prisma.user.create({ data: { email: `owner@${domain}`, passwordHash: hash, workspaceId: ws, roleId: adminRole, role: "admin", memberships: { create: { workspaceId: ws, roleId: adminRole } } } });
    await prisma.user.create({ data: { email: `member@${domain}`, passwordHash: hash, workspaceId: ws, roleId: viewerRole, memberships: { create: { workspaceId: ws, roleId: viewerRole } } } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearOidcCaches();
  });

  afterAll(async () => {
    await prisma.externalIdentity.deleteMany({ where: { provider: `sso:${connectionId}` } });
    await prisma.user.deleteMany({ where: { email: { endsWith: `@${domain}` } } });
    await prisma.user.deleteMany({ where: { email: `x-${tag}@elsewhere.test` } });
    await prisma.workspace.deleteMany({ where: { id: { in: [ws, other] } } });
  });

  it("signs a new person in with OIDC and provisions them just in time with the default role", async () => {
    const { location } = await ssoSignIn(`new@${domain}`);
    expect(location).toBe("/dashboard/projects");
    const { user, workspace } = await auth();
    expect(user.email).toBe(`new@${domain}`);
    expect(workspace.id).toBe(ws);
    expect(user.workspaceRole?.name).toBe("Viewer");
    expect(user.passwordHash).toBeNull();
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: "auth.sso_login", userId: user.id } })).toBe(1);
  });

  it("the flow cookie is single use and bound to the browser", async () => {
    jar.clear();
    let nonce = "";
    mockIdp(`new@${domain}`, () => nonce);
    const s = await start.GET(get(`/api/auth/sso/start?connection=${connectionId}`));
    const u = new URL(s.headers.get("location")!);
    nonce = u.searchParams.get("nonce")!;
    const state = u.searchParams.get("state")!;
    const cookie = jar.get(SSO_FLOW_COOKIE)!;
    // A different browser (no cookie) can't complete it.
    jar.clear();
    expect((await callback.GET(get(`/api/auth/sso/oidc/callback?code=abc&state=${state}`))).headers.get("location")).toBe("/login/sso?error=state");
    // Wrong state with the right cookie fails too.
    jar.set(SSO_FLOW_COOKIE, cookie);
    expect((await callback.GET(get(`/api/auth/sso/oidc/callback?code=abc&state=forged`))).headers.get("location")).toBe("/login/sso?error=state");
    // The cookie was consumed by that attempt: replaying it with the right state fails.
    jar.set(SSO_FLOW_COOKIE, cookie);
    const first = await callback.GET(get(`/api/auth/sso/oidc/callback?code=abc&state=${state}`));
    expect(first.headers.get("location")).toBe("/dashboard");
    jar.set(SSO_FLOW_COOKIE, cookie);
    expect((await callback.GET(get(`/api/auth/sso/oidc/callback?code=abc&state=${state}`))).headers.get("location")).toBe("/login/sso?error=state");
  });

  it("only trusts the IdP for the workspace's verified domains", async () => {
    await expect(
      provisionSsoUser({ id: connectionId, workspaceId: ws, jitProvisioning: true, defaultRoleId: viewerRole }, { email: `x-${tag}@elsewhere.test`, name: null, subject: "s1" })
    ).rejects.toMatchObject({ code: "domain_not_verified" });
  });

  it("without JIT, unknown people are refused; deactivated members are refused", async () => {
    const conn = { id: connectionId, workspaceId: ws, jitProvisioning: false, defaultRoleId: viewerRole };
    await expect(provisionSsoUser(conn, { email: `nobody@${domain}`, name: null, subject: "s2" })).rejects.toBeInstanceOf(SsoProvisionError);
    const m = await prisma.user.findFirstOrThrow({ where: { email: `member@${domain}` } });
    await prisma.membership.update({ where: { userId_workspaceId: { userId: m.id, workspaceId: ws } }, data: { status: "deactivated" } });
    await expect(provisionSsoUser(conn, { email: `member@${domain}`, name: null, subject: "s3" })).rejects.toMatchObject({ code: "deactivated" });
    await prisma.membership.update({ where: { userId_workspaceId: { userId: m.id, workspaceId: ws } }, data: { status: "active" } });
  });

  it("enforced SSO blocks password sign-in for the domain, except the break-glass admin", async () => {
    await prisma.ssoConnection.update({ where: { id: connectionId }, data: { enforce: true } });
    const blocked = await login.POST(new NextRequest("http://localhost/api/auth/login", { method: "POST", body: JSON.stringify({ email: `member@${domain}`, password: PASSWORD }), headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.201" } }));
    expect(blocked.status).toBe(403);
    const b = (await blocked.json()) as { code: string; ssoUrl: string };
    expect(b.code).toBe("sso_required");
    expect(b.ssoUrl).toContain(connectionId);
    // A wrong password still says "Invalid credentials" (no hint about SSO for wrong passwords).
    const wrong = await login.POST(new NextRequest("http://localhost/api/auth/login", { method: "POST", body: JSON.stringify({ email: `member@${domain}`, password: "nope-nope" }), headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.202" } }));
    expect(wrong.status).toBe(401);

    const owner = await login.POST(new NextRequest("http://localhost/api/auth/login", { method: "POST", body: JSON.stringify({ email: `owner@${domain}`, password: PASSWORD }), headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.203" } }));
    expect(owner.status).toBe(200);
    await prisma.ssoConnection.update({ where: { id: connectionId }, data: { enforce: false } });
  });

  it("a disabled connection can't be used", async () => {
    await prisma.ssoConnection.update({ where: { id: connectionId }, data: { enabled: false } });
    const s = await start.GET(get(`/api/auth/sso/start?connection=${connectionId}`));
    expect(s.headers.get("location")).toBe("/login/sso?error=disabled");
    await prisma.ssoConnection.update({ where: { id: connectionId }, data: { enabled: true } });
  });

  it("checks DNS TXT records for domain verification", async () => {
    expect(normalizeDomain("https://Acme.COM/path")).toBe("acme.com");
    expect(normalizeDomain("not a domain")).toBeNull();
    expect(emailDomain("A@Sub.Acme.com")).toBe("sub.acme.com");
    expect((await checkDomainTxt("acme.com", "tok", async () => [["v=spf1 -all"], ["noviant-verification=", "tok"]])).verified).toBe(true);
    expect((await checkDomainTxt("acme.com", "tok", async () => [["corely-verification=tok"]])).verified).toBe(true); // published before the rename
    expect((await checkDomainTxt("acme.com", "tok", async () => [["noviant-verification=other"]])).verified).toBe(false);
    const nx = await checkDomainTxt("acme.com", "tok", async () => {
      throw Object.assign(new Error("x"), { code: "ENOTFOUND" });
    });
    expect(nx).toMatchObject({ verified: false });
  });
});
