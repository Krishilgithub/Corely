/**
 * GET /api/sources/zendesk/callback — end of the Zendesk OAuth flow.
 *
 * The subdomain comes from the verified OAuth state (never from the query string), the code is
 * exchanged on that account's token endpoint, and the token is stored encrypted. Records who
 * connected (ExternalIdentity: Zendesk user id + email), then queues the first sync (which also sets
 * up the live-update webhooks when the person is a Zendesk admin). Reconnecting the same account
 * updates this person's own source in place.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { logAudit } from "@/lib/audit";
import { verifyOAuthCallback, sourcesRedirect } from "@/lib/oauth-state";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import {
  normalizeZendeskSubdomain,
  requestZendeskToken,
  zendeskClient,
  zendeskOAuthApp,
  zendeskTokenColumns,
  ZENDESK_PROVIDER,
  type ZendeskTokenResponse,
} from "@/modules/sources/connectors/zendesk-client";
import { recordExternalIdentity } from "@/modules/sources/connectors/zendesk-intercom-common";

export const dynamic = "force-dynamic";

const PROVIDER = ZENDESK_PROVIDER;

export async function GET(request: NextRequest) {
  const verified = await verifyOAuthCallback(request.nextUrl.searchParams, PROVIDER);
  if (!verified.ok) return verified.response;
  const { code, workspaceId, userId } = verified;

  if (!zendeskOAuthApp()) {
    console.error("[Zendesk Callback] Missing ZENDESK_CLIENT_ID or ZENDESK_CLIENT_SECRET");
    return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
  }
  const subdomain = normalizeZendeskSubdomain((verified.state.data as { subdomain?: string } | null)?.subdomain);
  if (!subdomain) return sourcesRedirect({ error: "invalid_state", provider: PROVIDER });

  let token: ZendeskTokenResponse;
  try {
    token = await requestZendeskToken(subdomain, {
      grant_type: "authorization_code",
      code,
      redirect_uri: appUrl("/api/sources/zendesk/callback"),
      scope: "read write",
    });
  } catch (err) {
    console.error("[Zendesk Callback] Token exchange failed:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }

  let me: { id: number; email?: string | null; name?: string | null; role?: string | null };
  try {
    const client = zendeskClient(subdomain, async () => token.access_token);
    me = (await client.get<{ user: typeof me }>("/api/v2/users/me.json")).user;
    if (!me?.id) throw new Error("no user");
  } catch (err) {
    console.error("[Zendesk Callback] Could not read the Zendesk profile:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }

  try {
    await recordExternalIdentity(userId, PROVIDER, me.id, me.email);

    const mine = await prisma.source.findMany({
      where: { workspaceId, userId, type: PROVIDER },
      select: { id: true, workspaceId: true, config: true },
    });
    const existing = mine.find(s => normalizeZendeskSubdomain((s.config as { zendeskSubdomain?: string } | null)?.zendeskSubdomain) === subdomain);
    const columns = zendeskTokenColumns(token);
    const identity = { zendeskSubdomain: subdomain, zendeskUserId: me.id, zendeskUserEmail: me.email ?? null, zendeskUserRole: me.role ?? null, scope: token.scope ?? "read write" };

    let source: { id: string; workspaceId: string };
    if (existing) {
      const config: Record<string, unknown> = { ...((existing.config ?? {}) as Record<string, unknown>), ...identity };
      // A new admin may be able to create the webhooks the previous one couldn't.
      if ((config.webhook as { status?: string } | undefined)?.status === "unavailable") delete config.webhook;
      source = await prisma.source.update({
        where: { id: existing.id },
        data: { ...columns, status: "idle", errorMessage: null, config: config as object },
        select: { id: true, workspaceId: true },
      });
    } else {
      await assertWithinLimit(workspaceId, "sources");
      source = await prisma.source.create({
        data: { workspaceId, userId, type: PROVIDER, name: `${subdomain}.zendesk.com`, status: "idle", itemsIndexed: 0, ...columns, config: identity },
        select: { id: true, workspaceId: true },
      });
    }

    await logAudit({
      workspaceId,
      userId,
      action: existing ? "source.reconnect" : "source.connect",
      targetType: "source",
      targetId: source.id,
      details: `${existing ? "Reconnected" : "Connected"} Zendesk account ${subdomain}.zendesk.com`,
      metadata: { provider: PROVIDER, role: me.role ?? null },
      request,
    });
    await enqueueSourceSync(source, "connect");
    return sourcesRedirect({ connected: PROVIDER, sourceId: source.id });
  } catch (err) {
    if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: PROVIDER });
    console.error("[Zendesk Callback Error]", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
