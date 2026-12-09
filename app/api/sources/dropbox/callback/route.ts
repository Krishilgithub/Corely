/**
 * GET /api/sources/dropbox/callback — end of the Dropbox OAuth flow.
 *
 * Exchanges the code for a short-lived access token (~4 h) and a refresh token (offline access), stored
 * encrypted; the connector refreshes them. Records who connected (ExternalIdentity: Dropbox account id +
 * email) and the account id (webhook routing), then queues the first sync. Reconnecting the same Dropbox
 * account updates this person's source in place.
 */
import { NextRequest } from "next/server";
import { appUrl } from "@/lib/app-url";
import { verifyOAuthCallback, sourcesRedirect } from "@/lib/oauth-state";
import { LimitExceededError } from "@/lib/billing/limits";
import { fetchWithRetry } from "@/lib/retry";
import { DROPBOX_OAUTH, isOAuthConfigured, requestToken, type TokenResponse } from "@/modules/sources/connectors/asana-dropbox-box-oauth";
import { recordExternalIdentity, saveConnectedSource } from "@/modules/sources/connectors/asana-dropbox-box-connect";
import { DROPBOX_API, teamRootOf, type DropboxAccount } from "@/modules/sources/connectors/dropbox";

export const dynamic = "force-dynamic";

const PROVIDER = "dropbox";

export async function GET(request: NextRequest) {
  const verified = await verifyOAuthCallback(request.nextUrl.searchParams, PROVIDER);
  if (!verified.ok) return verified.response;
  const { code, workspaceId, userId } = verified;

  if (!isOAuthConfigured(DROPBOX_OAUTH)) {
    console.error("[Dropbox Callback] Missing DROPBOX_APP_KEY or DROPBOX_APP_SECRET");
    return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
  }

  let token: TokenResponse;
  try {
    token = await requestToken(DROPBOX_OAUTH, {
      grant_type: "authorization_code",
      code,
      redirect_uri: appUrl("/api/sources/dropbox/callback"),
    });
  } catch (err) {
    console.error("[Dropbox Callback] Token exchange failed:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }

  let account: DropboxAccount;
  try {
    const res = await fetchWithRetry(`${DROPBOX_API}/users/get_current_account`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token.access_token}`, "Content-Type": "application/json" },
      body: "null",
    });
    const body = (await res.json().catch(() => ({}))) as DropboxAccount;
    if (!res.ok || !body.account_id) throw new Error(`get_current_account failed (${res.status})`);
    account = body;
  } catch (err) {
    console.error("[Dropbox Callback] Could not read the Dropbox account:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }

  try {
    await recordExternalIdentity(PROVIDER, userId, account.account_id, account.email);
    const label = account.team?.name ? `Dropbox · ${account.team.name}` : `Dropbox · ${account.email ?? account.name?.display_name ?? "account"}`;
    const saved = await saveConnectedSource({
      provider: DROPBOX_OAUTH,
      workspaceId,
      userId,
      accountKey: "dropboxAccountId",
      accountId: account.account_id,
      name: label,
      token,
      config: { dropboxEmail: account.email?.toLowerCase() ?? null, dropboxTeam: account.team?.name ?? null, dropboxTeamRoot: teamRootOf(account) },
      request,
    });
    return sourcesRedirect({ connected: PROVIDER, sourceId: saved.id });
  } catch (err) {
    if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: PROVIDER });
    console.error("[Dropbox Callback Error]", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
