/**
 * Signing and checking the login cookie's JWT. Edge-safe (only `jose`), so
 * middleware.ts can use it as well as lib/auth-server.ts and lib/session.ts.
 *
 * The JWT is only a pointer to a server-side Session row (`sid`). The row is the
 * source of truth: middleware checks the signature only, and auth() checks that
 * the row exists, is not revoked or expired, and that the user is still active.
 *
 * Tokens carry `typ: "session"` and audience `corely:session`, so a JWT signed for
 * any other purpose with the same key can never be used as a login cookie.
 */
import { SignJWT, jwtVerify } from "jose";

export const SESSION_COOKIE = "corely_session";
export const SESSION_AUDIENCE = "corely:session";
export const SESSION_TYP = "session";
/** How long a sign-in lasts. The cookie and the Session row expire together. */
export const SESSION_TTL_SEC = 60 * 60 * 24;

// The JWT secret signs and checks every login cookie. A fixed fallback in
// production would let anyone who has read this code forge a login, so in
// production the server refuses to run without it.
const DEV_ONLY_SECRET = "dev-only-insecure-jwt-secret-do-not-use-in-production";
const isProduction = process.env.NODE_ENV === "production";
// `next build` also runs with NODE_ENV=production and loads this file, but it
// never signs or checks a cookie, so a build machine does not need the secret.
const isBuildStep = process.env.NEXT_PHASE === "phase-production-build";

if (!process.env.JWT_SECRET) {
  if (isProduction && !isBuildStep) {
    throw new Error("JWT_SECRET is not set. Noviant will not start in production without it.");
  }
  if (!isProduction) {
    console.warn("[auth] JWT_SECRET is not set. Using an insecure development-only secret.");
  }
}

const key = new TextEncoder().encode(process.env.JWT_SECRET || DEV_ONLY_SECRET);

/**
 * "verify": password was right, a TOTP code is still needed. "enroll": the workspace requires MFA
 * and the user must set it up first. Either way the session can only reach /login/mfa and the MFA
 * routes until it is replaced by a full session (lib/mfa.ts).
 */
export type MfaPendingKind = "verify" | "enroll";

export interface SessionClaims {
  sid: string;
  userId: string;
  workspaceId: string;
  email?: string;
  /** Present only on a short-lived "MFA pending" session. */
  mfa?: MfaPendingKind;
}

export async function signSessionToken(claims: SessionClaims, expiresAt: Date): Promise<string> {
  return new SignJWT({ ...claims, typ: SESSION_TYP })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(claims.userId)
    .setAudience(SESSION_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(key);
}

/** Returns the claims of a valid, unexpired session token, or null. Never throws. */
export async function verifySessionToken(token: string | undefined | null): Promise<SessionClaims | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"],
      audience: SESSION_AUDIENCE,
    });
    if (
      payload.typ !== SESSION_TYP ||
      typeof payload.sid !== "string" ||
      typeof payload.userId !== "string" ||
      typeof payload.workspaceId !== "string" ||
      payload.sub !== payload.userId
    ) {
      return null;
    }
    return {
      sid: payload.sid,
      userId: payload.userId,
      workspaceId: payload.workspaceId,
      email: typeof payload.email === "string" ? payload.email : undefined,
      ...(payload.mfa === "verify" || payload.mfa === "enroll" ? { mfa: payload.mfa } : {}),
    };
  } catch {
    return null;
  }
}
