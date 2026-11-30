import { successResponse } from "@/lib/api-response";
import { clearSessionCookie, currentSessionId, revokeSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Signs this device out: revokes its Session row (so a copied cookie stops working too) and clears the cookie. */
export async function POST() {
  try {
    const sid = await currentSessionId();
    if (sid) await revokeSession(sid);
  } catch (err) {
    console.error("Logout: could not revoke the session:", (err as Error)?.message);
  }
  await clearSessionCookie();
  return successResponse({ loggedOut: true });
}
