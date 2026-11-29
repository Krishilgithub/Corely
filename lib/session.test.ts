/**
 * Server-side sessions: creation, validation, revocation, expiry, deactivated users,
 * token type confusion, lastSeenAt throttling, and auth() on top of them.
 * DB test: run against corely_test (see lib/test-utils.ts).
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "crypto";
import { SignJWT } from "jose";
import { describeDb } from "@/lib/test-utils";

// A tiny stand-in for next/headers' cookie store, so auth() can run outside Next.
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
}));

const { prisma } = await import("@/lib/db");
const session = await import("@/lib/session");
const { auth, getSession } = await import("@/lib/auth-server");
const { SESSION_COOKIE, verifySessionToken } = await import("@/lib/session-token");

const tag = randomUUID().slice(0, 8);
let workspaceId = "";
let userId = "";
const email = `a1-session-${tag}@example.test`;

describeDb("lib/session", () => {
  beforeAll(async () => {
    const ws = await prisma.workspace.create({ data: { name: `A1 ${tag}`, slug: `a1-session-${tag}` } });
    workspaceId = ws.id;
    const user = await prisma.user.create({ data: { email, workspaceId, role: "member" } });
    userId = user.id;
  });

  afterAll(async () => {
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  });

  beforeEach(async () => {
    jar.clear();
    await prisma.user.update({ where: { id: userId }, data: { status: "active" } });
  });

  const user = () => ({ id: userId, workspaceId, email });

  it("creates a session whose token validates and points at the row", async () => {
    const { session: row, token } = await session.createSession(user(), { ip: "10.0.0.1", userAgent: "UA" });
    const claims = await verifySessionToken(token);
    expect(claims?.sid).toBe(row.id);
    const ok = await session.validateSession(token);
    expect(ok?.user.id).toBe(userId);
    expect(ok?.session.id).toBe(row.id);
    expect(row.ip).toBe("10.0.0.1");
  });

  it("rejects a revoked session", async () => {
    const { session: row, token } = await session.createSession(user());
    expect(await session.revokeSession(row.id, userId)).toBe(true);
    expect(await session.validateSession(token)).toBeNull();
  });

  it("revokeSession with another user's id changes nothing", async () => {
    const { session: row, token } = await session.createSession(user());
    expect(await session.revokeSession(row.id, randomUUID())).toBe(false);
    expect(await session.validateSession(token)).not.toBeNull();
  });

  it("rejects an expired session even when the JWT is still valid", async () => {
    const { session: row, token } = await session.createSession(user());
    await prisma.session.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await session.validateSession(token)).toBeNull();
  });

  it("rejects a session whose row was deleted", async () => {
    const { session: row, token } = await session.createSession(user());
    await prisma.session.delete({ where: { id: row.id } });
    expect(await session.validateSession(token)).toBeNull();
  });

  it("rejects sessions of deactivated users", async () => {
    const { token } = await session.createSession(user());
    await prisma.user.update({ where: { id: userId }, data: { status: "deactivated" } });
    expect(await session.validateSession(token)).toBeNull();
  });

  it("rejects JWTs signed with the same key but not typed as a session (old OAuth state tokens)", async () => {
    const key = new TextEncoder().encode(process.env.JWT_SECRET || "dev-only-insecure-jwt-secret-do-not-use-in-production");
    const { session: row } = await session.createSession(user());
    const noAudience = await new SignJWT({ userId, workspaceId, sid: row.id, nonce: "x" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(key);
    expect(await session.validateSession(noAudience)).toBeNull();
    const wrongTyp = await new SignJWT({ userId, workspaceId, sid: row.id, typ: "oauth_state" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(userId)
      .setAudience("corely:session")
      .setExpirationTime("1h")
      .sign(key);
    expect(await session.validateSession(wrongTyp)).toBeNull();
    expect(await session.validateSession("not-a-jwt")).toBeNull();
  });

  it("revokeAllSessions keeps only the excepted session", async () => {
    const a = await session.createSession(user());
    const b = await session.createSession(user());
    const c = await session.createSession(user());
    const n = await session.revokeAllSessions(userId, { exceptSessionId: b.session.id });
    expect(n).toBeGreaterThanOrEqual(2);
    expect(await session.validateSession(a.token)).toBeNull();
    expect(await session.validateSession(b.token)).not.toBeNull();
    expect(await session.validateSession(c.token)).toBeNull();
    const active = await session.listActiveSessions(userId);
    expect(active.map((s) => s.id)).toEqual([b.session.id]);
    await session.revokeAllSessions(userId);
    expect(await session.validateSession(b.token)).toBeNull();
  });

  it("writes lastSeenAt at most every few minutes", async () => {
    const { session: row, token } = await session.createSession(user());
    const old = new Date(Date.now() - 10 * 60 * 1000);
    await prisma.session.update({ where: { id: row.id }, data: { lastSeenAt: old } });
    await session.validateSession(token);
    const touched = await prisma.session.findUniqueOrThrow({ where: { id: row.id } });
    expect(touched.lastSeenAt!.getTime()).toBeGreaterThan(old.getTime());
    await session.validateSession(token);
    const again = await prisma.session.findUniqueOrThrow({ where: { id: row.id } });
    expect(again.lastSeenAt!.getTime()).toBe(touched.lastSeenAt!.getTime());
  });

  it("auth() returns the user, workspace and session for a valid cookie and throws once revoked", async () => {
    const { session: row, token } = await session.createSession(user());
    jar.set(SESSION_COOKIE, token);
    const result = await auth();
    expect(result.user.id).toBe(userId);
    expect(result.workspace.id).toBe(workspaceId);
    expect(result.session?.id).toBe(row.id);
    expect((await getSession())?.sessionId).toBe(row.id);

    await session.revokeSession(row.id);
    await expect(auth()).rejects.toThrow("Unauthorized");
    expect(await getSession()).toBeNull();
  });

  it("auth() does not write roleId for legacy admins (no auto-heal)", async () => {
    await prisma.user.update({ where: { id: userId }, data: { role: "admin", roleId: null } });
    await prisma.workspaceRole.create({ data: { workspaceId, name: "Admin", permissions: [] } });
    const { token } = await session.createSession(user());
    jar.set(SESSION_COOKIE, token);
    await auth();
    const after = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(after.roleId).toBeNull();
    await prisma.user.update({ where: { id: userId }, data: { role: "member" } });
  });

  it("auth() throws without a cookie", async () => {
    await expect(auth()).rejects.toThrow("Unauthorized");
  });
});

it("describeUserAgent labels common browsers and devices", () => {
  const iphone =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
  expect(session.describeUserAgent(iphone)).toMatchObject({ browser: "Safari", os: "iPhone", device: "phone" });
  const mac =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
  expect(session.describeUserAgent(mac).label).toBe("Chrome on macOS");
  expect(session.describeUserAgent(null).device).toBe("unknown");
});
