import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { beginSignIn } from "@/lib/session";
import { logAudit } from "@/lib/audit";
import { pickSignInWorkspace, userInWorkspaceSummary } from "@/lib/memberships";
import { isBreakGlassAdmin, ssoEnforcementFor } from "@/lib/sso/connections";
import { checkRateLimit, clientIp, emailKey, rateLimit, resetRateLimit } from "@/lib/rate-limit";
import { CAPTCHA_AFTER_IP_FAILURES, CAPTCHA_AFTER_LOGIN_FAILURES, captchaEnabled, captchaErrorResponse, captchaTokenFrom, verifyCaptcha } from "@/lib/captcha";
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

const DEACTIVATED = "This account has been deactivated. Ask a workspace admin to restore it.";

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

    // After a few failures from this network, a CAPTCHA (when configured) is needed before the
    // password is even checked (lib/captcha.ts).
    const pairFails = MAX_FAILS_PER_IP_EMAIL - perPair.remaining;
    const ipFails = MAX_FAILS_PER_IP - perIp.remaining;
    if (captchaEnabled() && (pairFails >= CAPTCHA_AFTER_LOGIN_FAILURES || ipFails >= CAPTCHA_AFTER_IP_FAILURES)) {
      const captcha = await verifyCaptcha(captchaTokenFrom(body), { action: "login", ip });
      if (!captcha.ok) return captchaErrorResponse(captcha);
    }

    const user =
      (await prisma.user.findUnique({ where: { email } })) ??
      (await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } } }));

    const now = new Date();
    if (user?.lockedUntil && user.lockedUntil > now) {
      // Same answer as the IP limit, so a lock doesn't confirm the account exists.
      return errorResponse(TOO_MANY_ATTEMPTS, 429);
    }

    // Accounts without a password (never set, or created by an identity provider)
    // can't sign in with one: they must use "Forgot password" or their IdP.
    const passwordOk = await bcrypt.compare(password, user?.passwordHash || DUMMY_HASH);
    if (!user || !user.passwordHash || !passwordOk) {
      const [pairAfter, ipAfter] = await Promise.all([
        rateLimit({ key: ipEmailKey, limit: MAX_FAILS_PER_IP_EMAIL, windowSec: LOGIN_WINDOW_SEC }),
        rateLimit({ key: ipKey, limit: MAX_FAILS_PER_IP, windowSec: LOGIN_WINDOW_SEC }),
        user ? recordLoginFailure(user.id) : Promise.resolve(),
      ]);
      if (user) {
        await logAudit({
          workspaceId: user.workspaceId,
          userId: user.id,
          action: "auth.login_failed",
          details: user.passwordHash ? "Wrong password" : "Password sign-in for an account without a password",
          targetType: "user",
          targetId: user.id,
          request,
        });
      }
      // Tell the form to show the CAPTCHA for the next try once the threshold is reached.
      const captchaNext =
        captchaEnabled() &&
        (MAX_FAILS_PER_IP_EMAIL - pairAfter.remaining >= CAPTCHA_AFTER_LOGIN_FAILURES || MAX_FAILS_PER_IP - ipAfter.remaining >= CAPTCHA_AFTER_IP_FAILURES);
      if (captchaNext) {
        return NextResponse.json({ success: false, error: "Invalid credentials", code: "captcha_required", version: "v1" }, { status: 401 });
      }
      return errorResponse("Invalid credentials", 401);
    }

    // Deactivated everywhere, or in every workspace they belong to (ENT-09).
    const workspaceId = await pickSignInWorkspace(user);
    if (user.status === "deactivated" || !workspaceId) {
      await logAudit({ workspaceId: user.workspaceId, userId: user.id, action: "auth.login_blocked", details: "Sign-in refused: account deactivated", targetType: "user", targetId: user.id, request });
      return errorResponse(DEACTIVATED, 403);
    }

    // SSO enforcement (ENT-07): people on a verified domain whose workspace enforces SSO must use
    // their identity provider. Break-glass admins of that workspace may still use a password.
    const enforced = await ssoEnforcementFor(user.email);
    if (enforced && !(await isBreakGlassAdmin(user.id, enforced.workspaceId))) {
      await logAudit({ workspaceId: enforced.workspaceId, userId: user.id, action: "auth.login_blocked", details: "Password sign-in refused: SSO is enforced for this domain", targetType: "user", targetId: user.id, request });
      return NextResponse.json(
        {
          success: false,
          error: "Your company signs in with single sign-on. Continue with SSO.",
          code: "sso_required",
          ssoUrl: `/api/auth/sso/start?connection=${enforced.connection.id}&email=${encodeURIComponent(user.email)}`,
          version: "v1",
        },
        { status: 403 }
      );
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: now },
    });
    await resetRateLimit(ipEmailKey);

    const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { id: true, settings: true } });
    const { mfaPending } = await beginSignIn(user, workspace, request.headers, { method: "password" });

    await logAudit({
      workspaceId,
      userId: user.id,
      action: mfaPending ? "auth.login_mfa_pending" : "auth.login",
      details: mfaPending === "verify" ? "Password accepted; waiting for the two-factor code" : mfaPending === "enroll" ? "Password accepted; two-factor set-up required by the workspace" : "Signed in with password",
      targetType: "user",
      targetId: user.id,
      request,
    });

    if (mfaPending) {
      // The pending session can only open /login/mfa; nothing about the workspace is returned yet.
      return successResponse({ mfaRequired: mfaPending });
    }

    const effective = await userInWorkspaceSummary(user.id, workspaceId);
    return successResponse({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: effective.role,
        roleId: effective.roleId,
        roleName: effective.roleName,
        permissions: effective.permissions,
      },
      workspace: effective.workspace,
    });
  } catch (error) {
    console.error("Login error:", (error as Error)?.message);
    return errorResponse("Internal server error", 500);
  }
}
