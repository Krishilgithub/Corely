/**
 * The dashboard gate: unauthenticated or bad cookies go to /login?next=…,
 * valid session tokens pass (the database checks happen later in auth()).
 */
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { SignJWT } from "jose";
import { middleware, config } from "./middleware";
import { SESSION_COOKIE, signSessionToken } from "@/lib/session-token";
import { safeNextPath } from "@/lib/safe-next";

function req(path: string, cookie?: string) {
  return new NextRequest(`http://localhost:3200${path}`, {
    headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {},
  });
}

describe("middleware", () => {
  it("matches the dashboard only", () => {
    expect(config.matcher).toEqual(["/dashboard", "/dashboard/:path*"]);
  });

  it("redirects a request without a cookie to /login with next", async () => {
    const res = await middleware(req("/dashboard/sources?tab=all"));
    expect(res.status).toBe(307);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("next")).toBe("/dashboard/sources?tab=all");
  });

  it("redirects and clears a tampered or foreign-typed cookie", async () => {
    const key = new TextEncoder().encode(process.env.JWT_SECRET || "dev-only-insecure-jwt-secret-do-not-use-in-production");
    // The shape of the old OAuth state JWTs: same key, no session type/audience.
    const stateLike = await new SignJWT({ userId: "u", workspaceId: "w", nonce: "n" })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("1h")
      .sign(key);
    for (const bad of ["garbage", stateLike]) {
      const res = await middleware(req("/dashboard", bad));
      expect(res.status).toBe(307);
      expect(res.headers.get("set-cookie")).toContain(`${SESSION_COOKIE}=;`);
    }
  });

  it("redirects an expired session token", async () => {
    const token = await signSessionToken({ sid: "s", userId: "u", workspaceId: "w" }, new Date(Date.now() - 1000));
    const res = await middleware(req("/dashboard", token));
    expect(res.status).toBe(307);
  });

  it("lets a valid session token through", async () => {
    const token = await signSessionToken({ sid: "s", userId: "u", workspaceId: "w" }, new Date(Date.now() + 60_000));
    const res = await middleware(req("/dashboard/settings/security", token));
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });
});

describe("safeNextPath", () => {
  it("keeps same-site paths", () => {
    expect(safeNextPath("/dashboard/sources?x=1#y")).toBe("/dashboard/sources?x=1#y");
  });
  it("rejects anything that could leave the site or loop", () => {
    for (const bad of [
      "https://evil.example/",
      "//evil.example/x",
      "/\\evil.example",
      "\\\\evil.example",
      "javascript:alert(1)",
      "/dashboard\nSet-Cookie: x",
      "/login?next=/x",
      "/api/auth/logout",
      "dashboard",
      "",
      null,
    ]) {
      expect(safeNextPath(bad)).toBeNull();
    }
  });
});

describe("middleware: MFA pending sessions", () => {
  it("sends a session still waiting for its second factor to /login/mfa", async () => {
    for (const mfa of ["verify", "enroll"] as const) {
      const token = await signSessionToken({ sid: "s", userId: "u", workspaceId: "w", mfa }, new Date(Date.now() + 60_000));
      const res = await middleware(req("/dashboard/sources", token));
      expect(res.status).toBe(307);
      const loc = new URL(res.headers.get("location")!);
      expect(loc.pathname).toBe("/login/mfa");
      expect(loc.searchParams.get("next")).toBe("/dashboard/sources");
    }
  });
});
