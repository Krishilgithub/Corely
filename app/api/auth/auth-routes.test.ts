/**
 * Sign-in hardening (ENT-06, ENT-14), password reset (ENT-15) and session
 * revocation on logout/reset (ENT-08), calling the route handlers directly.
 * DB test: run against corely_test.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "crypto";
import bcrypt from "bcryptjs";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
}));

// forgot-password defers its work with after(); collect and run it explicitly.
const deferred: (() => unknown)[] = [];
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (fn: () => unknown) => void deferred.push(fn),
}));

const sentLinks: { to: string; link: string }[] = [];
vi.mock("@/lib/email", () => ({
  sendPasswordResetEmail: async (to: string, link: string) => {
    sentLinks.push({ to, link });
    return { success: true };
  },
}));

const { prisma } = await import("@/lib/db");
const login = await import("@/app/api/auth/login/route");
const logout = await import("@/app/api/auth/logout/route");
const forgot = await import("@/app/api/auth/forgot-password/route");
const reset = await import("@/app/api/auth/reset-password/route");
const { LOCK_AFTER_FAILURES, lockDurationMs } = await import("@/app/api/auth/login/throttle");
const { sha256 } = await import("@/lib/rate-limit");
const { SESSION_COOKIE } = await import("@/lib/session-token");
const { validateSession } = await import("@/lib/session");

const tag = randomUUID().slice(0, 8);
const PASSWORD = "Correct-Horse-9";
let workspaceId = "";
const emails = {
  main: `a1-login-${tag}@example.test`,
  nohash: `a1-nohash-${tag}@example.test`,
  lock: `a1-lock-${tag}@example.test`,
  off: `a1-off-${tag}@example.test`,
  reset: `a1-reset-${tag}@example.test`,
};
let ipCounter = 0;
/** A fresh client IP per test so rate-limit buckets don't leak between tests. */
const freshIp = () => `198.18.${Math.floor(Math.random() * 250)}.${++ipCounter % 250}`;

function post(url: string, body: unknown, ip = freshIp()) {
  return new NextRequest(`http://localhost${url}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", "x-forwarded-for": ip, "user-agent": "vitest" },
  });
}
async function json(res: Response) {
  return (await res.json()) as { success: boolean; data?: Record<string, unknown>; error?: string };
}

describeDb("auth routes", () => {
  beforeAll(async () => {
    workspaceId = (await prisma.workspace.create({ data: { name: `A1 ${tag}`, slug: `a1-auth-${tag}` } })).id;
    const hash = await bcrypt.hash(PASSWORD, 4);
    await prisma.user.createMany({
      data: [
        { email: emails.main, workspaceId, passwordHash: hash },
        { email: emails.nohash, workspaceId, passwordHash: null },
        { email: emails.lock, workspaceId, passwordHash: hash },
        { email: emails.off, workspaceId, passwordHash: hash, status: "deactivated" },
        { email: emails.reset, workspaceId, passwordHash: hash },
      ],
    });
  });
  afterAll(async () => {
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.rateLimitBucket.deleteMany({
      where: { OR: [{ key: { contains: "198.18." } }, { key: { startsWith: "forgot:email:" } }] },
    });
  });
  beforeEach(() => {
    jar.clear();
    deferred.length = 0;
    sentLinks.length = 0;
  });

  // ── Login ────────────────────────────────────────────────────

  it("signs in: creates a Session row, sets a cookie pointing at it, records lastLoginAt", async () => {
    const res = await login.POST(post("/api/auth/login", { email: emails.main, password: PASSWORD }));
    expect(res.status).toBe(200);
    const token = jar.get(SESSION_COOKIE);
    expect(token).toBeTruthy();
    const valid = await validateSession(token);
    expect(valid?.user.email).toBe(emails.main);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: emails.main } });
    expect(user.lastLoginAt).not.toBeNull();
    expect(user.failedLoginCount).toBe(0);
  });

  it("never sets a password for an account without one (ENT-06)", async () => {
    const res = await login.POST(post("/api/auth/login", { email: emails.nohash, password: "anything-at-all" }));
    expect(res.status).toBe(401);
    expect(jar.has(SESSION_COOKIE)).toBe(false);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: emails.nohash } });
    expect(user.passwordHash).toBeNull();
  });

  it("locks the account after repeated failures, across IPs, and refuses the right password while locked", async () => {
    for (let i = 0; i < LOCK_AFTER_FAILURES; i++) {
      const res = await login.POST(post("/api/auth/login", { email: emails.lock, password: "wrong" }));
      expect(res.status).toBe(401);
    }
    const locked = await prisma.user.findUniqueOrThrow({ where: { email: emails.lock } });
    expect(locked.failedLoginCount).toBe(LOCK_AFTER_FAILURES);
    expect(locked.lockedUntil!.getTime()).toBeGreaterThan(Date.now());

    const res = await login.POST(post("/api/auth/login", { email: emails.lock, password: PASSWORD }));
    expect(res.status).toBe(429);
    expect(jar.has(SESSION_COOKIE)).toBe(false);

    // Once the lock passes, the right password works and clears the counter.
    await prisma.user.update({ where: { email: emails.lock }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    const ok = await login.POST(post("/api/auth/login", { email: emails.lock, password: PASSWORD }));
    expect(ok.status).toBe(200);
    const after = await prisma.user.findUniqueOrThrow({ where: { email: emails.lock } });
    expect(after.failedLoginCount).toBe(0);
    expect(after.lockedUntil).toBeNull();
  });

  it("lock length doubles per further round of failures, capped at 24h", () => {
    expect(lockDurationMs(4)).toBe(0);
    expect(lockDurationMs(5)).toBe(15 * 60 * 1000);
    expect(lockDurationMs(10)).toBe(30 * 60 * 1000);
    expect(lockDurationMs(500)).toBe(24 * 60 * 60 * 1000);
  });

  it("limits failures per IP + email, even for unknown emails, with the same 429 as a lock", async () => {
    const ip = freshIp();
    const ghost = `a1-ghost-${tag}@example.test`;
    for (let i = 0; i < 5; i++) {
      expect((await login.POST(post("/api/auth/login", { email: ghost, password: "x" }, ip))).status).toBe(401);
    }
    const blocked = await login.POST(post("/api/auth/login", { email: ghost, password: "x" }, ip));
    expect(blocked.status).toBe(429);
    // A different IP is not affected by that bucket.
    expect((await login.POST(post("/api/auth/login", { email: ghost, password: "x" }))).status).toBe(401);
  });

  it("refuses deactivated users even with the right password", async () => {
    const res = await login.POST(post("/api/auth/login", { email: emails.off, password: PASSWORD }));
    expect(res.status).toBe(403);
    expect(jar.has(SESSION_COOKIE)).toBe(false);
  });

  it("logout revokes the session server-side, so a copied cookie stops working", async () => {
    await login.POST(post("/api/auth/login", { email: emails.main, password: PASSWORD }));
    const token = jar.get(SESSION_COOKIE)!;
    expect(await validateSession(token)).not.toBeNull();
    const res = await logout.POST();
    expect(res.status).toBe(200);
    expect(jar.has(SESSION_COOKIE)).toBe(false);
    expect(await validateSession(token)).toBeNull();
  });

  // ── Forgot / reset password ─────────────────────────────────

  it("forgot-password answers the same for known and unknown emails and stores only a hash", async () => {
    const known = await forgot.POST(post("/api/auth/forgot-password", { email: emails.reset }));
    const unknown = await forgot.POST(post("/api/auth/forgot-password", { email: `nobody-${tag}@example.test` }));
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect((await json(known)).data).toEqual((await json(unknown)).data);

    for (const fn of deferred) await fn();
    expect(sentLinks).toHaveLength(1);
    expect(sentLinks[0].to).toBe(emails.reset);
    const token = new URL(sentLinks[0].link).searchParams.get("token")!;
    const user = await prisma.user.findUniqueOrThrow({ where: { email: emails.reset } });
    expect(user.resetToken).not.toBe(token);
    expect(user.resetToken).toBe(sha256(token));
    expect(user.resetTokenExpiry!.getTime()).toBeGreaterThan(Date.now());
  });

  it("forgot-password still answers 200 when sending fails", async () => {
    const email = await import("@/lib/email");
    const spy = vi.spyOn(email, "sendPasswordResetEmail").mockResolvedValueOnce({ success: false, error: new Error("smtp") });
    const res = await forgot.POST(post("/api/auth/forgot-password", { email: emails.main }));
    for (const fn of deferred) await fn();
    expect(res.status).toBe(200);
    spy.mockRestore();
  });

  it("reset-password: works once, revokes every session, clears lockout; the link can't be reused", async () => {
    await login.POST(post("/api/auth/login", { email: emails.reset, password: PASSWORD }));
    const oldCookie = jar.get(SESSION_COOKIE)!;
    await prisma.user.update({ where: { email: emails.reset }, data: { failedLoginCount: 3 } });

    await forgot.POST(post("/api/auth/forgot-password", { email: emails.reset }));
    for (const fn of deferred) await fn();
    const token = new URL(sentLinks.at(-1)!.link).searchParams.get("token")!;

    const res = await reset.POST(post("/api/auth/reset-password", { token, newPassword: "Brand-New-Pass-1" }));
    expect(res.status).toBe(200);
    expect(await validateSession(oldCookie)).toBeNull();
    const user = await prisma.user.findUniqueOrThrow({ where: { email: emails.reset } });
    expect(user.resetToken).toBeNull();
    expect(user.failedLoginCount).toBe(0);
    expect(user.passwordChangedAt).not.toBeNull();
    expect(await bcrypt.compare("Brand-New-Pass-1", user.passwordHash!)).toBe(true);

    const again = await reset.POST(post("/api/auth/reset-password", { token, newPassword: "Another-Pass-22" }));
    expect(again.status).toBe(400);
  });

  it("reset-password refuses expired tokens and the stored hash itself", async () => {
    await forgot.POST(post("/api/auth/forgot-password", { email: emails.main }));
    for (const fn of deferred) await fn();
    const token = new URL(sentLinks.at(-1)!.link).searchParams.get("token")!;
    const stored = (await prisma.user.findUniqueOrThrow({ where: { email: emails.main } })).resetToken!;

    // Someone who can read the database can't use the stored value as a link.
    expect((await reset.POST(post("/api/auth/reset-password", { token: stored, newPassword: "Whatever-123" }))).status).toBe(400);

    await prisma.user.update({ where: { email: emails.main }, data: { resetTokenExpiry: new Date(Date.now() - 1000) } });
    const res = await reset.POST(post("/api/auth/reset-password", { token, newPassword: "Whatever-123" }));
    expect(res.status).toBe(400);
    expect((await json(res)).error).toMatch(/invalid or expired/i);
  });
});
