/**
 * GET /api/sources/box/callback — end of the Box OAuth 2.0 flow.
 *
 * Exchanges the code for an access token (60 min) and a single-use refresh token (rotated on every
 * refresh, see asana-dropbox-box-oauth.ts), stored encrypted. Records who connected (ExternalIdentity:
 * Box user id + login email), then queues the first sync. Reconnecting the same Box user updates this
 * person's source in place.
 */
import { NextRequest } from "next/server";
import { appUrl } from "@/lib/app-url";
import { verifyOAuthCallback, sourcesRedirect } from "@/lib/oauth-state";
import { LimitExceededError } from "@/lib/billing/limits";
import { fetchWithRetry } from "@/lib/retry";
import { BOX_OAUTH, isOAuthConfigured, requestToken, type TokenResponse } from "@/modules/sources/connectors/asana-dropbox-box-oauth";
import { recordExternalIdentity, saveConnectedSource } from "@/modules/sources/connectors/asana-dropbox-box-connect";
import { boxUrl } from "@/modules/sources/connectors/box";

export const dynamic = "force-dynamic";

const PROVIDER = "box";

export async function GET(request: NextRequest) {
  const verified = await verifyOAuthCallback(request.nextUrl.searchParams, PROVIDER);
  if (!verified.ok) return verified.response;
  const { code, workspaceId, userId } = verified;

  if (!isOAuthConfigured(BOX_OAUTH)) {
    console.error("[Box Callback] Missing BOX_CLIENT_ID or BOX_CLIENT_SECRET");
    return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
  }

  let token: TokenResponse;
  try {
    token = await requestToken(BOX_OAUTH, {
      grant_type: "authorization_code",
      code,
      redirect_uri: appUrl("/api/sources/box/callback"),
    });
  } catch (err) {
    console.error("[Box Callback] Token exchange failed:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }

  let me: { id: string; login?: string; name?: string; enterprise?: { name?: string } | null };
  try {
    const res = await fetchWithRetry(boxUrl("/users/me", { fields: "id,name,login,enterprise" }), {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    const body = (await res.json().catch(() => ({}))) as typeof me;
    if (!res.ok || !body.id) throw new Error(`users/me failed (${res.status})`);
    me = body;
  } catch (err) {
    console.error("[Box Callback] Could not read the Box user:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }

  try {
    await recordExternalIdentity(PROVIDER, userId, me.id, me.login);
    const saved = await saveConnectedSource({
      provider: BOX_OAUTH,
      workspaceId,
      userId,
      accountKey: "boxUserId",
      accountId: me.id,
      name: me.enterprise?.name ? `Box · ${me.enterprise.name}` : `Box · ${me.login ?? me.name ?? "account"}`,
      token,
      config: { boxLogin: me.login?.toLowerCase() ?? null, boxEnterprise: me.enterprise?.name ?? null },
      request,
    });
    return sourcesRedirect({ connected: PROVIDER, sourceId: saved.id });
  } catch (err) {
    if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: PROVIDER });
    console.error("[Box Callback Error]", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
