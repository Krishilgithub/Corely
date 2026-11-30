/**
 * CAPTCHA on sign-up, forgot-password and sign-in after failures (DB, corely_test). Cloudflare's
 * siteverify is a mocked global fetch; with the keys unset, every form behaves as before.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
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
const deferred: (() => unknown)[] = [];
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: (fn: () => unknown) => void deferred.push(fn) }));
vi.mock("@/lib/email", () => ({ sendPasswordResetEmail: async () => ({ success: true }) }));

describeDb("CAPTCHA on the public auth forms", async () => {
  const { prisma } = await import("@/lib/db");
  const register = await import("./route");
  const forgot = await import("@/app/api/auth/forgot-password/route");
  const login = await import("@/app/api/auth/login/route");
  const { CAPTCHA_AFTER_LOGIN_FAILURES } = await import("@/lib/captcha");

  const tag = randomUUID().slice(0, 8);
  const PASSWORD = "Correct-Horse-9";
  let workspaceId = "";
  const loginEmail = `cap-login-${tag}@example.test`;
  const created: string[] = [];
  let n = 0;
  const ip = () => `198.19.${Math.floor(Math.random() * 250)}.${++n % 250}`;
  const post = (url: string, body: unknown, from = ip()) =>
    new NextRequest(`http://localhost${url}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-forwarded-for": from, "user-agent": "vitest" } });
  const verify = vi.fn();
  const siteverify = (ok: boolean, action: string) => verify.mockResolvedValueOnce(new Response(JSON.stringify({ success: ok, action, "error-codes": ok ? [] : ["invalid-input-response"] })));

  beforeAll(async () => {
    workspaceId = (await prisma.workspace.create({ data: { name: `Cap ${tag}`, slug: `cap-${tag}` } })).id;
    await prisma.user.create({ data: { email: loginEmail, workspaceId, passwordHash: await bcrypt.hash(PASSWORD, 4) } });
  });
  beforeEach(() => {
    verify.mockReset();
    vi.stubGlobal("fetch", verify);
    jar.clear();
    deferred.length = 0;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    const users = await prisma.user.findMany({ where: { email: { in: created } }, select: { workspaceId: true } });
    await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, ...users.map((u) => u.workspaceId)] } } });
    await prisma.rateLimitBucket.deleteMany({ where: { OR: [{ key: { contains: "198.19." } }, { key: { startsWith: "forgot:email:" } }] } });
  });
  const enable = () => {
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret-test");
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "site-test");
  };
  const signup = (extra: Record<string, unknown> = {}) => {
    const email = `cap-new-${randomUUID().slice(0, 8)}@example.test`;
    created.push(email);
    return register.POST(post("/api/auth/register", { name: "Cap", company: `Cap Co ${tag}`, email, password: "long-enough-1", ...extra }));
  };

  it("disabled (no keys): sign-up and reset work without a token and Cloudflare is never called", async () => {
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    expect((await signup()).status).toBe(200);
    expect((await forgot.POST(post("/api/auth/forgot-password", { email: loginEmail }))).status).toBe(200);
    expect(verify).not.toHaveBeenCalled();
  });

  it("sign-up needs a valid token for the signup action", async () => {
    enable();
    const missing = await signup();
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ code: "captcha_required" });
    siteverify(false, "signup");
    expect((await signup({ captchaToken: "bad" })).status).toBe(400);
    siteverify(true, "login"); // a sign-in token replayed on sign-up
    expect((await signup({ captchaToken: "other-form" })).status).toBe(400);
    siteverify(true, "signup");
    expect((await signup({ captchaToken: "good" })).status).toBe(200);
    expect(String(verify.mock.calls.at(-1)?.[0])).toContain("challenges.cloudflare.com/turnstile/v0/siteverify");
  });

  it("forgot-password needs a token, and sends nothing without one", async () => {
    enable();
    const res = await forgot.POST(post("/api/auth/forgot-password", { email: loginEmail }));
    expect(res.status).toBe(400);
    expect(deferred).toHaveLength(0);
    siteverify(true, "forgot_password");
    expect((await forgot.POST(post("/api/auth/forgot-password", { email: loginEmail, captchaToken: "good" }))).status).toBe(200);
  });

  it("sign-in asks for a token only after repeated failures from one network", async () => {
    enable();
    const from = ip();
    // The first failures need no CAPTCHA; the one that reaches the threshold says the next try needs it.
    for (let i = 1; i <= CAPTCHA_AFTER_LOGIN_FAILURES; i++) {
      const res = await login.POST(post("/api/auth/login", { email: loginEmail, password: "wrong" }, from));
      expect(res.status).toBe(401);
      const body = await res.json();
      if (i < CAPTCHA_AFTER_LOGIN_FAILURES) expect(body.code).toBeUndefined();
      else expect(body.code).toBe("captcha_required");
    }
    expect(verify).not.toHaveBeenCalled();
    // Now even the right password is refused without a token (the password isn't checked).
    const blocked = await login.POST(post("/api/auth/login", { email: loginEmail, password: PASSWORD }, from));
    expect(blocked.status).toBe(400);
    expect(await blocked.json()).toMatchObject({ code: "captcha_required" });
    siteverify(true, "login");
    const ok = await login.POST(post("/api/auth/login", { email: loginEmail, password: PASSWORD, captchaToken: "good" }, from));
    expect(ok.status).toBe(200);
    // Another network isn't affected.
    const fresh = await login.POST(post("/api/auth/login", { email: loginEmail, password: PASSWORD }));
    expect(fresh.status).toBe(200);
  });
});
