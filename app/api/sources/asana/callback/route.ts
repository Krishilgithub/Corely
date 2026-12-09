/**
 * GET /api/sources/asana/callback — end of the Asana OAuth flow.
 *
 * Exchanges the code for an access token (1 h) and a refresh token, stored encrypted; the connector
 * refreshes them (asana-dropbox-box-oauth.ts). Records who connected (ExternalIdentity: Asana user gid +
 * email), then queues the first sync. Reconnecting updates this person's source for the same Asana user.
 */
import { NextRequest } from "next/server";
import { appUrl } from "@/lib/app-url";
import { verifyOAuthCallback, sourcesRedirect } from "@/lib/oauth-state";
import { LimitExceededError } from "@/lib/billing/limits";
import { fetchWithRetry } from "@/lib/retry";
import { ASANA_OAUTH, isOAuthConfigured, requestToken, type TokenResponse } from "@/modules/sources/connectors/asana-dropbox-box-oauth";
import { saveConnectedSource } from "@/modules/sources/connectors/asana-dropbox-box-connect";
import { asanaUrl, recordAsanaIdentity, type AsanaMe } from "@/modules/sources/connectors/asana";

export const dynamic = "force-dynamic";

const PROVIDER = "asana";

export async function GET(request: NextRequest) {
  const verified = await verifyOAuthCallback(request.nextUrl.searchParams, PROVIDER);
  if (!verified.ok) return verified.response;
  const { code, workspaceId, userId } = verified;

  if (!isOAuthConfigured(ASANA_OAUTH)) {
    console.error("[Asana Callback] Missing ASANA_CLIENT_ID or ASANA_CLIENT_SECRET");
    return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
  }

  let token: TokenResponse;
  try {
    token = await requestToken(ASANA_OAUTH, {
      grant_type: "authorization_code",
      code,
      redirect_uri: appUrl("/api/sources/asana/callback"),
    });
  } catch (err) {
    console.error("[Asana Callback] Token exchange failed:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }

  let me: AsanaMe;
  try {
    const res = await fetchWithRetry(asanaUrl("/users/me", { opt_fields: "gid,name,email,workspaces.name" }), {
      headers: { Authorization: `Bearer ${token.access_token}`, Accept: "application/json" },
    });
    const body = (await res.json().catch(() => ({}))) as { data?: AsanaMe };
    if (!res.ok || !body.data?.gid) throw new Error(`users/me failed (${res.status})`);
    me = body.data;
  } catch (err) {
    console.error("[Asana Callback] Could not read the Asana profile:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }

  try {
    await recordAsanaIdentity(userId, me.gid, me.email);
    const workspaces = me.workspaces ?? [];
    const saved = await saveConnectedSource({
      provider: ASANA_OAUTH,
      workspaceId,
      userId,
      accountKey: "asanaUserGid",
      accountId: me.gid,
      name: workspaces.length === 1 ? `Asana · ${workspaces[0].name}` : `Asana · ${me.email ?? me.name ?? "account"}`,
      token,
      config: { asanaEmail: me.email?.toLowerCase() ?? null, asanaName: me.name ?? null, asanaWorkspaces: workspaces.map(w => ({ gid: w.gid, name: w.name })) },
      request,
    });
    return sourcesRedirect({ connected: PROVIDER, sourceId: saved.id });
  } catch (err) {
    if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: PROVIDER });
    console.error("[Asana Callback Error]", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
