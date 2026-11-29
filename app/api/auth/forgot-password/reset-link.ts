import crypto from "crypto";
import { prisma } from "@/lib/db";
import { sendPasswordResetEmail } from "@/lib/email";
import { appUrl } from "@/lib/app-url";
import { sha256 } from "@/lib/rate-limit";

/** How long a reset link works. */
export const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

/** Creates a one-time reset token (only its sha256 is stored) and emails the link. */
export async function issueResetLink(email: string): Promise<void> {
  try {
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true, status: true } });
    if (!user || user.status === "deactivated") return;

    const token = crypto.randomBytes(32).toString("base64url");
    await prisma.user.update({
      where: { id: user.id },
      data: { resetToken: sha256(token), resetTokenExpiry: new Date(Date.now() + RESET_TOKEN_TTL_MS) },
    });

    const result = await sendPasswordResetEmail(user.email, appUrl(`/reset-password?token=${token}`));
    if (!result.success) {
      console.error("Forgot password: the reset email could not be sent (check EMAIL_USER / EMAIL_PASS).");
    }
  } catch (error) {
    console.error("Forgot password: issuing the reset link failed:", (error as Error)?.message);
  }
}
