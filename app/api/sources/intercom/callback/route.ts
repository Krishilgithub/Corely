/**
 * GET /api/sources/intercom/callback — end of the Intercom OAuth flow.
 *
 * Exchanges the code, finds the workspace's region and the connecting teammate with /me, stores the
 * token encrypted with the workspace (app_id: webhook routing) and region host in the config, records
 * the ExternalIdentity (Intercom admin id + email) and queues the first sync. Reconnecting the same
 * Intercom workspace updates this person's own source in place.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { logAudit } from "@/lib/audit";
import { verifyOAuthCallback, sourcesRedirect } from "@/lib/oauth-state";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { discoverIntercomWorkspace, exchangeIntercomCode, intercomOAuthApp, INTERCOM_PROVIDER, type IntercomAdmin } from "@/modules/sources/connectors/intercom-client";
import { recordExternalIdentity } from "@/modules/sources/connectors/zendesk-intercom-common";

export const dynamic = "force-dynamic";

const PROVIDER = INTERCOM_PROVIDER;

export async function GET(request: NextRequest) {
  const verified = await verifyOAuthCallback(request.nextUrl.searchParams, PROVIDER);
  if (!verified.ok) return verified.response;
  const { code, workspaceId, userId } = verified;

  if (!intercomOAuthApp()) {
    console.error("[Intercom Callback] Missing INTERCOM_CLIENT_ID or INTERCOM_CLIENT_SECRET");
    return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
  }

  let token: string;
  let apiBase: string;
  let me: IntercomAdmin;
  try {
    token = await exchangeIntercomCode(code);
    ({ apiBase, me } = await discoverIntercomWorkspace(token));
  } catch (err) {
    console.error("[Intercom Callback] Token exchange failed:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }
  const appId = me.app?.id_code ?? "";
  const workspaceName = me.app?.name?.trim() || "Intercom";

  try {
    await recordExternalIdentity(userId, PROVIDER, me.id, me.email);
    const mine = await prisma.source.findMany({
      where: { workspaceId, userId, type: PROVIDER },
      select: { id: true, workspaceId: true, config: true },
    });
    const existing = appId ? mine.find(s => (s.config as { intercomAppId?: string } | null)?.intercomAppId === appId) : undefined;
    const identity = { intercomAppId: appId, intercomAppName: workspaceName, intercomAdminId: String(me.id), intercomAdminEmail: me.email ?? null, intercomApiBase: apiBase };

    let source: { id: string; workspaceId: string };
    if (existing) {
      source = await prisma.source.update({
        where: { id: existing.id },
        data: {
          accessToken: encrypt(token),
          refreshToken: null,
          tokenExpiry: null,
          name: workspaceName,
          status: "idle",
          errorMessage: null,
          config: { ...((existing.config ?? {}) as Record<string, unknown>), ...identity },
        },
        select: { id: true, workspaceId: true },
      });
    } else {
      await assertWithinLimit(workspaceId, "sources");
      source = await prisma.source.create({
        data: { workspaceId, userId, type: PROVIDER, name: workspaceName, status: "idle", itemsIndexed: 0, accessToken: encrypt(token), config: identity },
        select: { id: true, workspaceId: true },
      });
    }

    await logAudit({
      workspaceId,
      userId,
      action: existing ? "source.reconnect" : "source.connect",
      targetType: "source",
      targetId: source.id,
      details: `${existing ? "Reconnected" : "Connected"} Intercom workspace ${workspaceName}`,
      metadata: { provider: PROVIDER, region: apiBase },
      request,
    });
    await enqueueSourceSync(source, "connect");
    return sourcesRedirect({ connected: PROVIDER, sourceId: source.id });
  } catch (err) {
    if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: PROVIDER });
    console.error("[Intercom Callback Error]", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
