import { NextRequest } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { clientIp, rateLimit, sha256 } from "@/lib/rate-limit";
import { revokeAllSessions } from "@/lib/session";

export const dynamic = "force-dynamic";

const schema = z.object({
  token: z.string().min(16).max(256),
  newPassword: z.string().min(8, "Password must be at least 8 characters").max(200, "Password is too long"),
});

const INVALID = "Invalid or expired reset token";

export async function POST(req: NextRequest) {
  try {
    const limited = await rateLimit({ key: `reset:ip:${clientIp(req.headers)}`, limit: 10, windowSec: 15 * 60 });
    if (!limited.success) {
      return errorResponse("Too many attempts. Wait 15 minutes and try again.", 429);
    }

    const body = await req.json().catch(() => null);
    if (!body?.token || !body?.newPassword) {
      return errorResponse("Token and new password are required", 400);
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return errorResponse(issue?.path[0] === "token" ? INVALID : issue?.message ?? "Invalid input", 400);
    }
    const { token, newPassword } = parsed.data;
    const tokenHash = sha256(token);

    const user = await prisma.user.findFirst({
      where: { resetToken: tokenHash, resetTokenExpiry: { gt: new Date() } },
      select: { id: true },
    });
    if (!user) {
      return errorResponse(INVALID, 400);
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    // Single use: the update only succeeds while the token is still on the row,
    // so two requests racing with one link can't both change the password.
    const updated = await prisma.user.updateMany({
      where: { id: user.id, resetToken: tokenHash, resetTokenExpiry: { gt: new Date() } },
      data: {
        passwordHash,
        resetToken: null,
        resetTokenExpiry: null,
        passwordChangedAt: new Date(),
        failedLoginCount: 0,
        lockedUntil: null,
      },
    });
    if (updated.count !== 1) {
      return errorResponse(INVALID, 400);
    }

    // Whoever had the old password is signed out everywhere.
    await revokeAllSessions(user.id);

    return successResponse({ message: "Password updated successfully" });
  } catch (error) {
    console.error("Reset password error:", (error as Error)?.message);
    return errorResponse("Internal server error", 500);
  }
}
