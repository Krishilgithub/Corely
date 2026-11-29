import { cookies } from "next/headers";
import { prisma } from "@/lib/db";
import { Permission, hasPermission } from "./rbac";
import { SESSION_COOKIE } from "./session-token";
import { validateSession, type SessionRow, type SessionUser } from "./session";

/**
 * What a valid login cookie resolves to. The cookie is a signed pointer to a
 * Session row; it is only accepted while that row is active (see lib/session.ts).
 */
export interface SessionPayload {
  userId: string;
  email: string;
  workspaceId: string;
  sessionId: string;
}

/**
 * The current request's session, checked against the database: null when there
 * is no cookie, the signature is wrong, or the session was revoked, has expired
 * or belongs to a deactivated user.
 */
export async function getSession(): Promise<SessionPayload | null> {
  const resolved = await resolveCookieSession();
  if (!resolved) return null;
  return {
    userId: resolved.user.id,
    email: resolved.user.email,
    workspaceId: resolved.session.workspaceId,
    sessionId: resolved.session.id,
  };
}

async function resolveCookieSession(): Promise<{ session: SessionRow; user: SessionUser } | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  try {
    return await validateSession(token);
  } catch (err) {
    console.error("[auth] session lookup failed:", (err as Error)?.message);
    return null;
  }
}

// Dev-only: lets local tools (like Omni Studio test requests) call the API
// without a login cookie. Only active when NODE_ENV is "development" and
// OMNI_DEV_USER_ID is set. A real cookie always wins.
function devBypassUserId(): string | null {
  if (process.env.NODE_ENV !== "development") return null;
  return process.env.OMNI_DEV_USER_ID || null;
}

/**
 * The signed-in user and their workspace. Throws Error("Unauthorized") when
 * there is no active session, so routes can answer 401.
 * `session` is null only for the development bypass.
 */
export async function auth(): Promise<{
  user: SessionUser;
  workspace: SessionUser["workspace"];
  session: SessionRow | null;
}> {
  const resolved = await resolveCookieSession();
  if (resolved) {
    return { user: resolved.user, workspace: resolved.user.workspace, session: resolved.session };
  }

  const devUserId = devBypassUserId();
  if (devUserId) {
    const user = await prisma.user.findUnique({
      where: { id: devUserId },
      include: { workspace: true, workspaceRole: true },
    });
    if (user && user.status !== "deactivated") {
      return { user, workspace: user.workspace, session: null };
    }
  }

  throw new Error("Unauthorized");
}

export async function requirePermission(permission: Permission) {
  const { user } = await auth();

  if (!user.workspaceRole || !hasPermission(user.workspaceRole.permissions, permission)) {
    throw new Error("Forbidden: Insufficient permissions");
  }

  return user;
}
