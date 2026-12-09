/**
 * GET /api/sources/hubspot/callback — end of the HubSpot OAuth flow (CON-19).
 *
 * Exchanges the code, stores the access token, refresh token and expiry (encrypted), reads the portal
 * and the connecting user from HubSpot's token info, records who connected (ExternalIdentity: HubSpot
 * user id + email, matched against record owners for restricted documents), and queues the first sync.
 * Reconnecting updates this user's own source for the same portal (refreshed scopes included).
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { logAudit } from "@/lib/audit";
import { verifyOAuthCallback, sourcesRedirect } from "@/lib/oauth-state";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import {
  hubspotTokenColumns,
  hubspotTokenInfo,
  requestHubSpotToken,
  type HubSpotTokenInfo,
  type HubSpotTokenResponse,
} from "@/modules/sources/connectors/hubspot-client";
import { recordHubSpotIdentity } from "@/modules/sources/connectors/hubspot";

export const dynamic = "force-dynamic";

const PROVIDER = "hubspot";

export async function GET(request: NextRequest) {
  // Checks the user, the state (single use, same user and workspace) and the code.
  const verified = await verifyOAuthCallback(request.nextUrl.searchParams, PROVIDER);
  if (!verified.ok) return verified.response;
  const { code, workspaceId, userId } = verified;

  if (!process.env.HUBSPOT_CLIENT_ID || !process.env.HUBSPOT_CLIENT_SECRET) {
    console.error("[HubSpot Callback] Missing HUBSPOT_CLIENT_ID or HUBSPOT_CLIENT_SECRET");
    return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
  }

  let token: HubSpotTokenResponse;
  let info: HubSpotTokenInfo;
  try {
    token = await requestHubSpotToken({
      grant_type: "authorization_code",
      code,
      redirect_uri: appUrl("/api/sources/hubspot/callback"),
    });
    info = await hubspotTokenInfo(token.access_token);
  } catch (err) {
    console.error("[HubSpot Callback] Token exchange failed:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }

  const portalId = String(info.hub_id);
  const portalName = info.hub_domain || `HubSpot ${portalId}`;
  const scopes = Array.isArray(info.scopes) ? info.scopes : [];

  try {
    await recordHubSpotIdentity(userId, info.user_id, info.user);

    // Reconnecting updates this user's own source for this portal; it never touches someone else's.
    const mine = await prisma.source.findMany({
      where: { workspaceId, userId, type: PROVIDER },
      select: { id: true, workspaceId: true, config: true },
    });
    const existing = mine.find(s => String((s.config as { hubspotPortalId?: unknown } | null)?.hubspotPortalId ?? "") === portalId);

    const columns = hubspotTokenColumns(token);
    const portalConfig = {
      hubspotPortalId: portalId,
      hubspotDomain: info.hub_domain ?? null,
      hubspotUserId: info.user_id ? String(info.user_id) : null,
      scopes,
    };
    let source: { id: string; workspaceId: string };
    if (existing) {
      source = await prisma.source.update({
        where: { id: existing.id },
        data: {
          ...columns,
          name: portalName,
          status: "idle",
          errorMessage: null,
          config: { ...((existing.config ?? {}) as Record<string, unknown>), ...portalConfig },
        },
        select: { id: true, workspaceId: true },
      });
    } else {
      await assertWithinLimit(workspaceId, "sources");
      source = await prisma.source.create({
        data: {
          workspaceId,
          userId,
          type: PROVIDER,
          name: portalName,
          status: "idle",
          itemsIndexed: 0,
          ...columns,
          config: portalConfig,
        },
        select: { id: true, workspaceId: true },
      });
    }

    await logAudit({
      workspaceId,
      userId,
      action: existing ? "source.reconnect" : "source.connect",
      targetType: "source",
      targetId: source.id,
      details: `${existing ? "Reconnected" : "Connected"} HubSpot portal ${portalName}`,
      metadata: { provider: PROVIDER, portalId, scopes },
      request,
    });
    await enqueueSourceSync(source, "connect");
    return sourcesRedirect({ connected: PROVIDER, sourceId: source.id });
  } catch (err) {
    if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: PROVIDER });
    console.error("[HubSpot Callback Error]", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
