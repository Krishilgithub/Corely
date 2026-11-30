/**
 * Two-factor authentication: enrolment, sign-in with a code, replay protection, recovery codes,
 * rate limiting, what an "MFA pending" session may and may not do, the workspace "Require MFA"
 * setting (forced enrolment), and disabling with re-authentication.
 * DB test: run against corely_test.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "crypto";
import bcrypt from "bcryptjs";
import { NextRequest } from "next/server";
import { generate } from "otplib";
import { describeDb } from "@/lib/test-utils";

// The TOTP secret is encrypted with lib/crypto: give the test a key.
vi.hoisted(() => {
  process.env.ENCRYPTION_KEYS = `t1:${Buffer.alloc(32, 7).toString("base64")}`;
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
const { auth, authAllowingMfaPending } = await import("@/lib/auth-server");
const { validateSession } = await import("@/lib/session");
const { SESSION_COOKIE, verifySessionToken } = await import("@/lib/session-token");
const login = await import("@/app/api/auth/login/route");
const status = await import("./route");
const setup = await import("./setup/route");
const enable = await import("./enable/route");
const verify = await import("./verify/route");
const disable = await import("./disable/route");
const regenerate = await import("./recovery-codes/route");
const { MAX_VERIFY_FAILS } = await import("@/lib/mfa");

const tag = randomUUID().slice(0, 8);
const PASSWORD = "Mfa-Password-77";
let workspaceId = "";
let strictWorkspaceId = "";
const emails = { main: `b5-mfa-${tag}@example.test`, strict: `b5-mfa-strict-${tag}@example.test`, brute: `b5-mfa-brute-${tag}@example.test` };

let ipN = 0;
const ip = () => `198.51.100.${(++ipN % 200) + 1}`;
const req = (url: string, body?: unknown, fixedIp?: string) =>
  new NextRequest(`http://localhost${url}`, {
    method: "POST",
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "content-type": "application/json", "x-forwarded-for": fixedIp ?? ip(), "user-agent": "vitest" },
  });
const json = async (res: Response) => (await res.json()) as { success: boolean; data?: Record<string, unknown>; error?: string };
const code = (secret: string, offsetSec = 0) => generate({ secret, epoch: Math.floor(Date.now() / 1000) + offsetSec });

async function passwordLogin(email: string) {
  jar.clear();
  const res = await login.POST(req("/api/auth/login", { email, password: PASSWORD }));
  return { res, body: await json(res) };
}

describeDb("MFA (TOTP)", () => {
  let secret = "";
  let recovery: string[] = [];

  beforeAll(async () => {
    workspaceId = (await prisma.workspace.create({ data: { name: `B5 mfa ${tag}`, slug: `b5-mfa-${tag}` } })).id;
    strictWorkspaceId = (await prisma.workspace.create({ data: { name: `B5 strict ${tag}`, slug: `b5-mfa-strict-${tag}`, settings: { requireMfa: true } } })).id;
    const hash = await bcrypt.hash(PASSWORD, 4);
    for (const [email, ws] of [[emails.main, workspaceId], [emails.brute, workspaceId], [emails.strict, strictWorkspaceId]] as const) {
      await prisma.user.create({ data: { email, passwordHash: hash, workspaceId: ws, memberships: { create: { workspaceId: ws } } } });
    }
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, strictWorkspaceId] } } });
  });

  beforeEach(() => jar.clear());

  it("enrols: setup gives a QR code, a wrong code is refused, the right one turns MFA on with 10 recovery codes", async () => {
    const { body } = await passwordLogin(emails.main);
    expect(body.data!.user).toBeTruthy(); // no MFA yet: a full sign-in
    const otherDevice = jar.get(SESSION_COOKIE)!;
    // A second device for the same user.
    await passwordLogin(emails.main);
    const thisDevice = jar.get(SESSION_COOKIE)!;

    const s = await json(await setup.POST());
    secret = s.data!.secret as string;
    expect(s.data!.qr).toMatch(/^data:image\/png;base64,/);
    expect(s.data!.uri).toMatch(/^otpauth:\/\/totp\//);
    const stored = await prisma.user.findUniqueOrThrow({ where: { email: emails.main } });
    expect(stored.mfaSecretEnc).toBeTruthy();
    expect(stored.mfaSecretEnc).not.toContain(secret); // encrypted at rest
    expect(stored.mfaEnabledAt).toBeNull();

    expect((await enable.POST(req("/e", { code: "000000" }))).status).toBe(400);
    const ok = await enable.POST(req("/e", { code: await code(secret) }));
    expect(ok.status).toBe(200);
    recovery = (await json(ok)).data!.recoveryCodes as string[];
    expect(recovery).toHaveLength(10);
    expect(new Set(recovery).size).toBe(10);

    const after = await prisma.user.findUniqueOrThrow({ where: { email: emails.main } });
    expect(after.mfaEnabledAt).not.toBeNull();
    expect((after.mfaRecoveryCodes as string[]).some((h) => recovery.includes(h))).toBe(false); // only hashes stored
    // This device stays signed in; the other device is signed out.
    expect(await validateSession(thisDevice)).not.toBeNull();
    expect(await validateSession(otherDevice)).toBeNull();
    expect((await json(await status.GET())).data).toMatchObject({ enabled: true, recoveryCodesLeft: 10, pending: null });
  });

  it("a password sign-in now only gets a short 'MFA pending' session that can't use the app", async () => {
    const { res, body } = await passwordLogin(emails.main);
    expect(res.status).toBe(200);
    expect(body.data).toEqual({ mfaRequired: "verify" });
    const token = jar.get(SESSION_COOKIE)!;
    expect((await verifySessionToken(token))?.mfa).toBe("verify");
    const row = await prisma.session.findFirstOrThrow({ where: { id: (await verifySessionToken(token))!.sid } });
    expect(row.mfaVerified).toBe(false);
    expect(row.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(10 * 60_000 + 1000);

    // Every normal route goes through auth(): refused.
    await expect(auth()).rejects.toThrow("Unauthorized");
    expect(await validateSession(token)).toBeNull();
    // MFA routes see it as pending; enrolment routes refuse a "verify" session.
    expect((await authAllowingMfaPending()).mfaPending).toBe("verify");
    expect((await setup.POST()).status).toBe(403);
    expect((await disable.POST(req("/d", { password: PASSWORD, code: "123456" }))).status).toBe(401);
    expect((await regenerate.POST(req("/r", { code: "123456" }))).status).toBe(401);
  });

  it("verifies with a code, replaces the pending session, and refuses the same code twice", async () => {
    await passwordLogin(emails.main);
    const pending = jar.get(SESSION_COOKIE)!;
    const next = await code(secret, 30);
    expect((await verify.POST(req("/v", { code: "111111" }))).status).toBe(400);
    const ok = await verify.POST(req("/v", { code: next, next: "/dashboard/sources" }));
    expect(ok.status).toBe(200);
    expect((await json(ok)).data!.next).toBe("/dashboard/sources");
    const full = jar.get(SESSION_COOKIE)!;
    expect(full).not.toBe(pending);
    expect((await verifySessionToken(full))?.mfa).toBeUndefined();
    expect((await auth()).user.email).toBe(emails.main);
    // The pending session is gone.
    expect(await authAllowingMfaPending().catch(() => null)).toBeTruthy();
    jar.set(SESSION_COOKIE, pending);
    await expect(authAllowingMfaPending()).rejects.toThrow("Unauthorized");

    // Replay: the same code in a new sign-in is refused.
    await passwordLogin(emails.main);
    expect((await verify.POST(req("/v", { code: next }))).status).toBe(400);
  });

  it("a verify call from a full session is refused", async () => {
    await passwordLogin(emails.main);
    await verify.POST(req("/v", { code: await code(secret, -30) }));
    expect((await verify.POST(req("/v", { code: await code(secret) }))).status).toBe(400);
  });

  it("recovery codes work once each", async () => {
    await passwordLogin(emails.main);
    const ok = await verify.POST(req("/v", { recoveryCode: recovery[0].toUpperCase() }));
    expect(ok.status).toBe(200);
    expect((await json(ok)).data!.recoveryCodesLeft).toBe(9);
    await passwordLogin(emails.main);
    expect((await verify.POST(req("/v", { recoveryCode: recovery[0] }))).status).toBe(400);
  });

  it("rate-limits wrong codes", async () => {
    await prisma.user.update({ where: { email: emails.brute }, data: { mfaSecretEnc: (await prisma.user.findUniqueOrThrow({ where: { email: emails.main } })).mfaSecretEnc, mfaEnabledAt: new Date() } });
    await passwordLogin(emails.brute);
    for (let i = 0; i < MAX_VERIFY_FAILS; i++) expect((await verify.POST(req("/v", { code: "000000" }))).status).toBe(400);
    expect((await verify.POST(req("/v", { code: "000000" }))).status).toBe(429);
  });

  it("disabling needs the password and a code", async () => {
    await passwordLogin(emails.main);
    await verify.POST(req("/v", { recoveryCode: recovery[1] }));
    expect((await disable.POST(req("/d", { password: "wrong", code: recovery[2] }))).status).toBe(400);
    expect((await disable.POST(req("/d", { password: PASSWORD, code: "000000" }))).status).toBe(400);
    expect((await disable.POST(req("/d", { password: PASSWORD, code: recovery[2] }))).status).toBe(200);
    const u = await prisma.user.findUniqueOrThrow({ where: { email: emails.main } });
    expect(u.mfaEnabledAt).toBeNull();
    expect(u.mfaSecretEnc).toBeNull();
  });

  it("a workspace that requires MFA forces enrolment before sign-in completes, then refuses disabling", async () => {
    const { body } = await passwordLogin(emails.strict);
    expect(body.data).toEqual({ mfaRequired: "enroll" });
    await expect(auth()).rejects.toThrow("Unauthorized");
    expect((await verify.POST(req("/v", { code: "123456" }))).status).toBe(400);

    const s = await json(await setup.POST());
    const strictSecret = s.data!.secret as string;
    const ok = await enable.POST(req("/e", { code: await code(strictSecret), next: "/dashboard" }));
    expect(ok.status).toBe(200);
    expect((await json(ok)).data!.next).toBe("/dashboard");
    const { workspace } = await auth();
    expect(workspace.id).toBe(strictWorkspaceId);

    const res = await disable.POST(req("/d", { password: PASSWORD, code: await code(strictSecret, 30) }));
    expect(res.status).toBe(409);
  });
});
