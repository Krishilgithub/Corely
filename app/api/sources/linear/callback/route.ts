/**
 * GET /api/sources/linear/callback — end of the Linear OAuth flow.
 *
 * Exchanges the code and stores the access token, the refresh token and the expiry, all encrypted
 * (CON-10: Linear access tokens expire; linear-client.ts refreshes them). Records who connected
 * (ExternalIdentity: Linear user id + email) and the Linear organization (webhook routing), then
 * queues the first sync. Reconnecting updates this user's own source for the same organization.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { logAudit } from "@/lib/audit";
import { fetchWithRetry } from "@/lib/retry";
import { verifyOAuthCallback, sourcesRedirect } from "@/lib/oauth-state";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { LINEAR_API, requestLinearToken, tokenColumns } from "@/modules/sources/connectors/linear-client";
import { recordLinearIdentity } from "@/modules/sources/connectors/linear";

export const dynamic = "force-dynamic";

const PROVIDER = "linear";

export async function GET(request: NextRequest) {
  // Checks the user, the state (single use, same user and workspace) and the code.
  const verified = await verifyOAuthCallback(request.nextUrl.searchParams, PROVIDER);
  if (!verified.ok) return verified.response;
  const { code, workspaceId, userId } = verified;

  if (!process.env.LINEAR_CLIENT_ID || !process.env.LINEAR_CLIENT_SECRET) {
    console.error("[Linear Callback] Missing LINEAR_CLIENT_ID or LINEAR_CLIENT_SECRET");
    return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
  }

  let token: Awaited<ReturnType<typeof requestLinearToken>>;
  try {
    token = await requestLinearToken({
      grant_type: "authorization_code",
      code,
      redirect_uri: appUrl("/api/sources/linear/callback"),
    });
  } catch (err) {
    console.error("[Linear Callback] Token exchange failed:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }

  let viewer: { id: string; email?: string | null; name?: string | null };
  let org: { id: string; name: string };
  try {
    const res = await fetchWithRetry(LINEAR_API, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token.access_token}` },
      body: JSON.stringify({ query: "query { viewer { id email name } organization { id name } }" }),
    });
    const body = (await res.json().catch(() => ({}))) as { data?: { viewer?: typeof viewer; organization?: typeof org } };
    if (!res.ok || !body.data?.viewer?.id || !body.data.organization?.id) throw new Error(`viewer query failed (${res.status})`);
    viewer = body.data.viewer;
    org = body.data.organization;
  } catch (err) {
    console.error("[Linear Callback] Could not read the Linear profile:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }

  try {
    await recordLinearIdentity(userId, viewer.id, viewer.email);

    // Reconnecting updates this user's own source for this organization; it never touches someone else's.
    const mine = await prisma.source.findMany({
      where: { workspaceId, userId, type: PROVIDER },
      select: { id: true, workspaceId: true, config: true },
    });
    const existing =
      mine.find(s => (s.config as { linearOrgId?: string } | null)?.linearOrgId === org.id) ??
      mine.find(s => !(s.config as { linearOrgId?: string } | null)?.linearOrgId);

    const columns = tokenColumns(token);
    let source: { id: string; workspaceId: string };
    if (existing) {
      source = await prisma.source.update({
        where: { id: existing.id },
        data: {
          ...columns,
          // A token response without a refresh token means a long-lived token: drop any stale one.
          refreshToken: columns.refreshToken ?? null,
          name: org.name,
          status: "idle",
          errorMessage: null,
          config: { ...((existing.config ?? {}) as Record<string, unknown>), linearOrgId: org.id, linearOrgName: org.name, linearUserId: viewer.id },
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
          name: org.name || "Linear Workspace",
          status: "idle",
          itemsIndexed: 0,
          ...columns,
          config: { linearOrgId: org.id, linearOrgName: org.name, linearUserId: viewer.id },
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
      details: `${existing ? "Reconnected" : "Connected"} Linear workspace ${org.name}`,
      metadata: { provider: PROVIDER, refreshable: Boolean(token.refresh_token) },
      request,
    });
    await enqueueSourceSync(source, "connect");
    return sourcesRedirect({ connected: PROVIDER, sourceId: source.id });
  } catch (err) {
    if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: PROVIDER });
    console.error("[Linear Callback Error]", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
