import { afterEach, describe, expect, it, vi } from "vitest";
import { captchaEnabled, captchaErrorResponse, captchaTokenFrom, turnstileSiteKey, verifyCaptcha, TURNSTILE_VERIFY_URL } from "./captcha";

const on = () => {
  vi.stubEnv("TURNSTILE_SECRET_KEY", "0x4AAAAAAA-test-secret");
  vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "0x4AAAAAAA-test-site");
};
const reply = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("CAPTCHA (Turnstile)", () => {
  it("is off unless both keys are set, and then passes every check without calling Cloudflare", async () => {
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "site");
    expect(captchaEnabled()).toBe(false);
    expect(turnstileSiteKey()).toBeNull();
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret");
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "");
    expect(captchaEnabled()).toBe(false);
    const f = vi.fn();
    expect(await verifyCaptcha(null, { action: "signup", fetch: f })).toEqual({ ok: true, skipped: true });
    expect(f).not.toHaveBeenCalled();
  });

  it("needs a token when on", async () => {
    on();
    expect(turnstileSiteKey()).toBe("0x4AAAAAAA-test-site");
    const f = vi.fn();
    expect(await verifyCaptcha(null, { action: "signup", fetch: f })).toEqual({ ok: false, reason: "missing" });
    expect(await verifyCaptcha("x".repeat(2049), { action: "signup", fetch: f })).toEqual({ ok: false, reason: "missing" });
    expect(f).not.toHaveBeenCalled();
  });

  it("verifies with siteverify: secret, token and visitor IP, form-encoded", async () => {
    on();
    const f = reply({ success: true, action: "signup", hostname: "noviant.krishilagrawal.dev", "error-codes": [] });
    expect(await verifyCaptcha("tok-1", { action: "signup", ip: "203.0.113.9", fetch: f })).toEqual({ ok: true, skipped: false });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(TURNSTILE_VERIFY_URL);
    expect(init.method).toBe("POST");
    const sent = new URLSearchParams(init.body as URLSearchParams);
    expect(Object.fromEntries(sent)).toEqual({ secret: "0x4AAAAAAA-test-secret", response: "tok-1", remoteip: "203.0.113.9" });
  });

  it("rejects failed, replayed and other-form tokens", async () => {
    on();
    expect(await verifyCaptcha("t", { action: "signup", fetch: reply({ success: false, "error-codes": ["invalid-input-response"] }) })).toEqual({
      ok: false,
      reason: "invalid",
      codes: ["invalid-input-response"],
    });
    expect(await verifyCaptcha("t", { action: "signup", fetch: reply({ success: false, "error-codes": ["timeout-or-duplicate"] }) })).toMatchObject({ ok: false, reason: "invalid" });
    expect(await verifyCaptcha("t", { action: "signup", fetch: reply({ success: true, action: "login" }) })).toEqual({ ok: false, reason: "invalid", codes: ["action-mismatch"] });
  });

  it("fails closed when Cloudflare can't be reached or our secret is wrong", async () => {
    on();
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await verifyCaptcha("t", { action: "login", fetch: vi.fn(async () => { throw new TypeError("fetch failed"); }) })).toEqual({ ok: false, reason: "unavailable" });
    expect(await verifyCaptcha("t", { action: "login", fetch: reply({}, 500) })).toEqual({ ok: false, reason: "unavailable" });
    expect(await verifyCaptcha("t", { action: "login", fetch: reply({ success: false, "error-codes": ["invalid-input-secret"] }) })).toMatchObject({ ok: false, reason: "unavailable" });
  });

  it("reads the token from the body and answers with code captcha_required", async () => {
    expect(captchaTokenFrom({ captchaToken: " abc " })).toBe("abc");
    expect(captchaTokenFrom({ captchaToken: 5 })).toBeNull();
    expect(captchaTokenFrom(null)).toBeNull();
    const res = captchaErrorResponse({ ok: false, reason: "missing" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, code: "captcha_required" });
    expect(captchaErrorResponse({ ok: false, reason: "unavailable" }).status).toBe(503);
  });
});
