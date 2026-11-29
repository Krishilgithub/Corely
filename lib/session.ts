/**
 * Server-side sessions (the `sessions` table). Every sign-in creates one row;
 * the login cookie is a signed JWT that only carries the row's id (`sid`).
 * Revoking the row signs that device out on its next request, whatever the JWT says.
 *
 * - createSession / startSession: on login and register.
 * - revokeSession: logout, "Sign out" on one device.
 * - revokeAllSessions(userId, { exceptSessionId }): password change (keep the current
 *   device), password reset and deactivation (everything).
 * - validateSession: used by auth() in lib/auth-server.ts.
 */
import { cookies } from "next/headers";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { clientIp } from "@/lib/rate-limit";
import {
  SESSION_COOKIE,
  SESSION_TTL_SEC,
  signSessionToken,
  verifySessionToken,
} from "@/lib/session-token";

export { SESSION_COOKIE, SESSION_TTL_SEC } from "@/lib/session-token";

/** lastSeenAt is written at most this often per session, to keep auth() cheap. */
export const LAST_SEEN_INTERVAL_MS = 5 * 60 * 1000;

const userInclude = { workspace: true, workspaceRole: true } satisfies Prisma.UserInclude;
export type SessionUser = Prisma.UserGetPayload<{ include: typeof userInclude }>;
export type SessionRow = Prisma.SessionGetPayload<object>;

export interface RequestMeta {
  ip?: string | null;
  userAgent?: string | null;
}

export function requestMeta(headers: Headers): RequestMeta {
  return {
    ip: clientIp(headers),
    userAgent: headers.get("user-agent")?.slice(0, 512) ?? null,
  };
}

/** Creates a Session row and the signed token for its cookie. */
export async function createSession(
  user: { id: string; workspaceId: string; email: string },
  meta: RequestMeta = {},
  options: { mfaVerified?: boolean; ttlSec?: number } = {}
): Promise<{ session: SessionRow; token: string }> {
  const expiresAt = new Date(Date.now() + (options.ttlSec ?? SESSION_TTL_SEC) * 1000);
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      workspaceId: user.workspaceId,
      expiresAt,
      lastSeenAt: new Date(),
      ip: meta.ip ?? null,
      userAgent: meta.userAgent ?? null,
      mfaVerified: options.mfaVerified ?? false,
    },
  });
  const token = await signSessionToken(
    { sid: session.id, userId: user.id, workspaceId: user.workspaceId, email: user.email },
    expiresAt
  );
  // Housekeeping: drop this user's sessions that ended more than 30 days ago.
  prisma.session
    .deleteMany({
      where: {
        userId: user.id,
        OR: [
          { expiresAt: { lt: new Date(Date.now() - 30 * 86400_000) } },
          { revokedAt: { lt: new Date(Date.now() - 30 * 86400_000) } },
        ],
      },
    })
    .catch(() => {});
  return { session, token };
}

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE);
}

/** Creates the session and sets the cookie: the whole sign-in step for a route handler. */
export async function startSession(
  user: { id: string; workspaceId: string; email: string },
  headers: Headers,
  options: { mfaVerified?: boolean } = {}
): Promise<SessionRow> {
  const { session, token } = await createSession(user, requestMeta(headers), options);
  await setSessionCookie(token, session.expiresAt);
  return session;
}

/** The `sid` in the current request's cookie (signature checked), without touching the database. */
export async function currentSessionId(): Promise<string | null> {
  const cookieStore = await cookies();
  const claims = await verifySessionToken(cookieStore.get(SESSION_COOKIE)?.value);
  return claims?.sid ?? null;
}

/**
 * Loads and checks the session behind a cookie token. Returns null when the
 * token is invalid, the row is missing, revoked or expired, the token doesn't
 * match the row, or the user is deactivated or no longer in that workspace.
 */
export async function validateSession(
  token: string | undefined | null
): Promise<{ session: SessionRow; user: SessionUser } | null> {
  const claims = await verifySessionToken(token);
  if (!claims) return null;

  const row = await prisma.session.findUnique({
    where: { id: claims.sid },
    include: { user: { include: userInclude } },
  });
  if (!row) return null;
  const now = new Date();
  if (row.revokedAt || row.expiresAt <= now) return null;
  if (row.userId !== claims.userId || row.workspaceId !== claims.workspaceId) return null;
  const { user, ...session } = row;
  if (!user || user.status === "deactivated") return null;
  if (user.workspaceId !== session.workspaceId) return null;

  await touchSession(session, now);
  return { session, user };
}

/** Records activity, at most once every LAST_SEEN_INTERVAL_MS per session. */
export async function touchSession(session: SessionRow, now = new Date()): Promise<void> {
  if (session.lastSeenAt && now.getTime() - session.lastSeenAt.getTime() < LAST_SEEN_INTERVAL_MS) return;
  const threshold = new Date(now.getTime() - LAST_SEEN_INTERVAL_MS);
  try {
    await prisma.session.updateMany({
      where: { id: session.id, OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: threshold } }] },
      data: { lastSeenAt: now },
    });
    session.lastSeenAt = now;
  } catch {
    // Activity tracking must never fail a request.
  }
}

/** Revokes one session. With `userId`, only if it belongs to that user. Returns whether a row changed. */
export async function revokeSession(sessionId: string, userId?: string): Promise<boolean> {
  const res = await prisma.session.updateMany({
    where: { id: sessionId, ...(userId ? { userId } : {}), revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return res.count > 0;
}

/** Revokes every active session of a user, optionally keeping one (the current device). */
export async function revokeAllSessions(
  userId: string,
  options: { exceptSessionId?: string | null } = {}
): Promise<number> {
  const res = await prisma.session.updateMany({
    where: {
      userId,
      revokedAt: null,
      ...(options.exceptSessionId ? { id: { not: options.exceptSessionId } } : {}),
    },
    data: { revokedAt: new Date() },
  });
  return res.count;
}

/** Signed-in devices for a user: sessions that are neither revoked nor expired, newest activity first. */
export async function listActiveSessions(userId: string): Promise<SessionRow[]> {
  return prisma.session.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: [{ lastSeenAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    take: 100,
  });
}

/** "Chrome on macOS" style label and a device kind, from a User-Agent string. */
export function describeUserAgent(ua: string | null | undefined): {
  browser: string;
  os: string;
  device: "phone" | "tablet" | "desktop" | "unknown";
  label: string;
} {
  if (!ua) return { browser: "Unknown browser", os: "unknown device", device: "unknown", label: "Unknown device" };
  const s = ua;
  const browser = /Edg(e|A|iOS)?\//.test(s)
    ? "Edge"
    : /OPR\/|Opera/.test(s)
      ? "Opera"
      : /Firefox\/|FxiOS\//.test(s)
        ? "Firefox"
        : /CriOS\/|Chrome\//.test(s)
          ? "Chrome"
          : /Safari\//.test(s)
            ? "Safari"
            : /curl|node|undici|python|Go-http/i.test(s)
              ? "Script"
              : "Browser";
  const os = /iPhone/.test(s)
    ? "iPhone"
    : /iPad/.test(s)
      ? "iPad"
      : /Android/.test(s)
        ? "Android"
        : /Windows/.test(s)
          ? "Windows"
          : /Mac OS X|Macintosh/.test(s)
            ? "macOS"
            : /CrOS/.test(s)
              ? "ChromeOS"
              : /Linux/.test(s)
                ? "Linux"
                : "unknown OS";
  const device: "phone" | "tablet" | "desktop" =
    /iPad|Tablet/.test(s) || (/Android/.test(s) && !/Mobile/.test(s))
      ? "tablet"
      : /iPhone|Mobile|Android/.test(s)
        ? "phone"
        : "desktop";
  return { browser, os, device, label: `${browser} on ${os}` };
}
