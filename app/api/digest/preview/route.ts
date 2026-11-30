import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { rateLimit } from "@/lib/rate-limit";
import { buildDigest } from "@/lib/digest/build";
import { readDigestPreferences } from "@/lib/digest/prefs";
import { renderDigestEmail } from "@/lib/digest/render";
import { sendDigest, unsubscribeUrl } from "@/lib/digest/send";

export const dynamic = "force-dynamic";

function fail(error: unknown, label: string) {
  if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
  console.error(`${label} error:`, error);
  return errorResponse("Internal Server Error", 500);
}

/** GET /api/digest/preview — your digest for the active workspace as it would be sent now (not sent). */
export async function GET() {
  try {
    const { user } = await auth();
    const row = await prisma.user.findUnique({ where: { id: user.id }, select: { preferences: true } });
    const prefs = readDigestPreferences(row?.preferences);
    // Preview every section the person follows, even with the digest turned off.
    const digest = await buildDigest(user.id, user.workspaceId, { ...prefs, frequency: prefs.frequency === "off" ? "weekly" : prefs.frequency });
    if (!digest) return errorResponse("You are not an active member of this workspace", 403);
    const email = renderDigestEmail(digest, unsubscribeUrl(user.id), { preview: true });
    return successResponse({ digest, subject: email.subject, html: email.html, text: email.text });
  } catch (error) {
    return fail(error, "GET /api/digest/preview");
  }
}

/** POST /api/digest/preview — email yourself a preview now. At most 5 an hour. */
export async function POST() {
  try {
    const { user } = await auth();
    const limit = await rateLimit(`digest-preview:${user.id}`, 5, 3600);
    if (!limit.success) return errorResponse("You've sent several previews already. Try again later.", 429);
    const outcome = await sendDigest(user.id, user.workspaceId, { preview: true });
    if (outcome.status === "failed") return errorResponse(`The preview couldn't be sent: ${outcome.reason}`, 502);
    if (outcome.status === "skipped") return errorResponse(`The preview couldn't be built: ${outcome.reason}`, 409);
    return successResponse({ sentTo: outcome.digest.recipient.email, delivered: outcome.delivered, items: outcome.digest.total });
  } catch (error) {
    return fail(error, "POST /api/digest/preview");
  }
}
