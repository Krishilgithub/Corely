import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => ({ prisma: (await import("./google-test-harness")).fakeDb.prisma }));
vi.mock("@/lib/crypto", () => ({ decrypt: (s: string) => s, encrypt: (s: string) => s }));

import { fakeDb, googleError, invalidGrantError } from "./google-test-harness";
import { googleCall, GoogleReconnectError, isGoogleAuthError, isRetryableGoogleError, upsertGoogleIdentity } from "./google-auth";
import { hasScopes } from "./google-oauth";

describe("Google error classification", () => {
  it("revoked grants and 401s need a reconnect; push-domain 401s and 404s do not", () => {
    expect(isGoogleAuthError(invalidGrantError())).toBe(true);
    expect(isGoogleAuthError(googleError(401, "authError"))).toBe(true);
    expect(isGoogleAuthError(googleError(403, "ACCESS_TOKEN_SCOPE_INSUFFICIENT"))).toBe(true);
    expect(isGoogleAuthError(googleError(401, "push.webhookUrlUnauthorized", "Unauthorized WebHook callback channel"))).toBe(false);
    expect(isGoogleAuthError(googleError(404, "notFound"))).toBe(false);
  });

  it("retries 429/5xx and 403 rate limits, not other 403s", () => {
    expect(isRetryableGoogleError(googleError(429))).toBe(true);
    expect(isRetryableGoogleError(googleError(503))).toBe(true);
    expect(isRetryableGoogleError(googleError(403, "userRateLimitExceeded"))).toBe(true);
    expect(isRetryableGoogleError(googleError(403, "insufficientFilePermissions"))).toBe(false);
  });

  it("googleCall turns a lost grant into a Reconnect Google error without retrying", async () => {
    const fn = vi.fn(async () => {
      throw invalidGrantError();
    });
    const err = await googleCall("Gmail", fn).catch(e => e);
    expect(err).toBeInstanceOf(GoogleReconnectError);
    expect(err.message).toMatch(/^Reconnect Google: Noviant's access to Gmail/);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("OAuth helpers", () => {
  it("hasScopes requires every product scope", () => {
    const granted = "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/drive.readonly";
    expect(hasScopes(granted, ["https://www.googleapis.com/auth/drive.readonly"])).toBe(true);
    expect(hasScopes(granted, ["https://www.googleapis.com/auth/gmail.readonly"])).toBe(false);
  });

  it("upsertGoogleIdentity creates the identity but never takes one owned by another user", async () => {
    const ext = fakeDb.prisma.externalIdentity;
    await upsertGoogleIdentity("user-1", { id: "g-1", email: "a@acme.test" });
    expect(ext.create).toHaveBeenCalledWith({ data: { userId: "user-1", provider: "google", externalId: "g-1", email: "a@acme.test" } });

    ext.findUnique.mockResolvedValueOnce({ id: "x", userId: "someone-else", email: "a@acme.test" } as never);
    await upsertGoogleIdentity("user-1", { id: "g-1", email: "new@acme.test" });
    expect(ext.update).not.toHaveBeenCalled();

    ext.findUnique.mockResolvedValueOnce({ id: "x", userId: "user-1", email: "old@acme.test" } as never);
    await upsertGoogleIdentity("user-1", { id: "g-1", email: "new@acme.test" });
    expect(ext.update).toHaveBeenCalledWith({ where: { id: "x" }, data: { email: "new@acme.test" } });
  });
});
