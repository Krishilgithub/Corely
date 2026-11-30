import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { revokeAllSessions } from "@/lib/session";
import { logAudit } from "@/lib/audit";
import { successResponse, errorResponse } from "@/lib/api-response";
import bcrypt from "bcryptjs";
import { z } from "zod";

export const dynamic = "force-dynamic";

const passwordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  newPassword: z.string().min(8, "New password must be at least 8 characters"),
});

export async function POST(req: NextRequest) {
  try {
    const { user, session } = await auth();

    const body = await req.json();
    const result = passwordSchema.safeParse(body);
    if (!result.success) {
      return errorResponse(result.error.issues[0].message, 400);
    }

    const { currentPassword, newPassword } = result.data;

    // Verify current password
    if (!user.passwordHash) {
      return errorResponse("No password is set for this account (e.g. registered via OAuth). Cannot change password.", 400);
    }

    const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isMatch) {
      return errorResponse("Current password is incorrect.", 400);
    }

    if (currentPassword === newPassword) {
      return errorResponse("New password must be different from your current password.", 400);
    }

    // Hash new password with stronger cost factor
    const hashedNewPassword = await bcrypt.hash(newPassword, 12);

    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: hashedNewPassword, passwordChangedAt: new Date() },
    });

    // Sign out every other device; this one stays signed in (ENT-08).
    await revokeAllSessions(user.id, { exceptSessionId: session?.id ?? null });

    // Hash-chained audit entry (lib/audit.ts). logAudit never throws, so a failed write can't undo the change.
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "password_changed",
      targetType: "user",
      targetId: user.id,
      details: "Password changed; other sessions signed out",
      request: req,
    });

    return successResponse({ success: true, message: "Password updated successfully" });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("POST /api/settings/password error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
