/**
 * Central sign-in gate for the dashboard. Runs before every /dashboard request:
 * no login cookie, or one whose signature/expiry/type is wrong, redirects to
 * /login?next=<the page>. It only checks the JWT (cheap, no database on the edge);
 * whether the session was revoked or the user deactivated is checked by auth() in
 * every API route, and the dashboard then sends the person to /login as well.
 *
 * A short-lived "MFA pending" session (password accepted, second factor still needed, see
 * lib/session.ts beginSignIn) carries an `mfa` claim; it is sent to /login/mfa instead.
 */
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/session-token";

export async function middleware(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const claims = await verifySessionToken(token);
  const { pathname, search } = request.nextUrl;
  if (claims?.mfa) {
    const mfa = new URL("/login/mfa", request.url);
    mfa.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(mfa);
  }
  if (claims) return NextResponse.next();

  const login = new URL("/login", request.url);
  login.searchParams.set("next", `${pathname}${search}`);
  const res = NextResponse.redirect(login);
  // A cookie that fails the check (old format, tampered, expired) is useless: drop it.
  if (token) res.cookies.delete(SESSION_COOKIE);
  return res;
}

export const config = {
  matcher: ["/dashboard", "/dashboard/:path*"],
};
