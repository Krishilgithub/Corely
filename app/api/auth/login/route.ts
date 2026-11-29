import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { startSession } from "@/lib/session";
import { checkRateLimit, clientIp, emailKey, rateLimit, resetRateLimit } from "@/lib/rate-limit";
import {
  LOGIN_WINDOW_SEC,
  MAX_FAILS_PER_IP,
  MAX_FAILS_PER_IP_EMAIL,
  TOO_MANY_ATTEMPTS,
  recordLoginFailure,
} from "./throttle";

export const dynamic = "force-dynamic";

const loginSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(1, "Password is required").max(1024),
});

// A real bcrypt hash, compared against when there is no user (or no password)
// so response time doesn't reveal whether the account exists.
const DUMMY_HASH = bcrypt.hashSync("corely-timing-equalizer", 10);

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const result = loginSchema.safeParse(body);
    if (!result.success) {
      return errorResponse("Invalid email or password format", 400);
    }

    const { email, password } = result.data;
    const ip = clientIp(request.headers);
    const ipEmailKey = `login:fail:${ip}:${emailKey(email)}`;
    const ipKey = `login:fail-ip:${ip}`;

    // Only failures count, so people signing in normally are never limited.
    const [perPair, perIp] = await Promise.all([
      checkRateLimit({ key: ipEmailKey, limit: MAX_FAILS_PER_IP_EMAIL }),
      checkRateLimit({ key: ipKey, limit: MAX_FAILS_PER_IP }),
    ]);
    if (!perPair.success || !perIp.success) {
      return errorResponse(TOO_MANY_ATTEMPTS, 429);
    }

    const user = await prisma.user.findUnique({
      where: { email },
      include: { workspace: true, workspaceRole: true },
    });

    const now = new Date();
    if (user?.lockedUntil && user.lockedUntil > now) {
      // Same answer as the IP limit, so a lock doesn't confirm the account exists.
      return errorResponse(TOO_MANY_ATTEMPTS, 429);
    }

    // Accounts without a password (never set, or created by an identity provider)
    // can't sign in with one: they must use "Forgot password" or their IdP.
    const passwordOk = await bcrypt.compare(password, user?.passwordHash || DUMMY_HASH);
    if (!user || !user.passwordHash || !passwordOk) {
      await Promise.all([
        rateLimit({ key: ipEmailKey, limit: MAX_FAILS_PER_IP_EMAIL, windowSec: LOGIN_WINDOW_SEC }),
        rateLimit({ key: ipKey, limit: MAX_FAILS_PER_IP, windowSec: LOGIN_WINDOW_SEC }),
        user ? recordLoginFailure(user.id) : Promise.resolve(),
      ]);
      return errorResponse("Invalid credentials", 401);
    }

    if (user.status === "deactivated") {
      return errorResponse("This account has been deactivated. Ask a workspace admin to restore it.", 403);
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: now },
    });
    await resetRateLimit(ipEmailKey);
    await startSession(user, request.headers);

    return successResponse({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        roleId: user.roleId,
        roleName: user.workspaceRole?.name || (user.role === "admin" ? "Admin" : "Member"),
        permissions: user.workspaceRole?.permissions || [],
      },
      workspace: user.workspace,
    });
  } catch (error) {
    console.error("Login error:", (error as Error)?.message);
    return errorResponse("Internal server error", 500);
  }
}
