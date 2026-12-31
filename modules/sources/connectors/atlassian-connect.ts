/**
 * OAuth 2.0 (3LO) connect + callback for Jira and Confluence (CON-19).
 *
 * GET /api/sources/jira/connect and /api/sources/confluence/connect start the flow with that
 * product's scopes (read + the write scopes Noviant's actions need + offline_access + read:me); both
 * come back to the ONE callback registered on the Atlassian app, /api/sources/atlassian/callback,
 * with the product kept in the single-use OAuth state (lib/oauth-state.ts).
 *
 * The callback exchanges the code, lists the sites the grant covers (accessible-resources), and
 * creates or updates one Source per site for this person and product (reconnect updates in place,
 * matched on cloud id). Sources made by one consent share the token pair (config.atlassianGrantId),
 * so a rotated refresh token is saved to all of them.
 */
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { logAudit } from "@/lib/audit";
import { beginOAuthConnect, verifyOAuthCallback, sourcesRedirect } from "@/lib/oauth-state";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { CONFLUENCE_WRITE_SCOPES, JIRA_WRITE_SCOPES } from "@/lib/actions/providers/atlassian";
import {
  ATLASSIAN_BASE_SCOPES,
  ATLASSIAN_CALLBACK_PATH,
  ATLASSIAN_OAUTH_PROVIDER,
  CONFLUENCE_READ_SCOPES,
  JIRA_READ_SCOPES,
  atlassianAuthorizeUrl,
  fetchAccessibleResources,
  fetchAtlassianMe,
  isAtlassianProduct,
  readAtlassianConfig,
  requestAtlassianToken,
  sitesForProduct,
  tokenColumns,
  type AtlassianProduct,
  type AtlassianTokenResponse,
} from "./atlassian-client";
import { recordAtlassianIdentity } from "./atlassian-acl";

export const PRODUCT_NAME: Record<AtlassianProduct, string> = { jira: "Jira", confluence: "Confluence" };

export function scopesFor(product: AtlassianProduct): string[] {
  return [
    ...ATLASSIAN_BASE_SCOPES,
    ...(product === "jira" ? [...JIRA_READ_SCOPES, ...JIRA_WRITE_SCOPES] : [...CONFLUENCE_READ_SCOPES, ...CONFLUENCE_WRITE_SCOPES]),
  ];
}

export async function startAtlassianConnect(product: AtlassianProduct): Promise<NextResponse> {
  try {
    const clientId = process.env.ATLASSIAN_CLIENT_ID?.trim();
    if (!clientId || !process.env.ATLASSIAN_CLIENT_SECRET?.trim()) {
      console.error("[Atlassian Connect] ATLASSIAN_CLIENT_ID / ATLASSIAN_CLIENT_SECRET are not set");
      return sourcesRedirect({ error: "not_configured", provider: product });
    }
    const begun = await beginOAuthConnect(ATLASSIAN_OAUTH_PROVIDER, { data: { product }, sourceType: product });
    if (!begun.ok) return begun.response;
    return NextResponse.redirect(
      atlassianAuthorizeUrl({ clientId, redirectUri: appUrl(ATLASSIAN_CALLBACK_PATH), scopes: scopesFor(product), state: begun.state })
    );
  } catch (err) {
    console.error("[Atlassian Connect Error]", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider: product });
  }
}

export async function completeAtlassianConnect(request: NextRequest): Promise<NextResponse> {
  const verified = await verifyOAuthCallback(request.nextUrl.searchParams, ATLASSIAN_OAUTH_PROVIDER);
  if (!verified.ok) return verified.response;
  const { code, workspaceId, userId } = verified;
  const product = (verified.state.data as { product?: unknown } | null)?.product;
  if (!isAtlassianProduct(product)) return sourcesRedirect({ error: "invalid_state", provider: ATLASSIAN_OAUTH_PROVIDER });
  if (!process.env.ATLASSIAN_CLIENT_ID?.trim() || !process.env.ATLASSIAN_CLIENT_SECRET?.trim()) {
    return sourcesRedirect({ error: "not_configured", provider: product });
  }

  let token: AtlassianTokenResponse;
  try {
    token = await requestAtlassianToken({ grant_type: "authorization_code", code, redirect_uri: appUrl(ATLASSIAN_CALLBACK_PATH) });
  } catch (err) {
    console.error("[Atlassian Callback] Token exchange failed:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: product });
  }

  let sites: Awaited<ReturnType<typeof fetchAccessibleResources>>;
  let me: Awaited<ReturnType<typeof fetchAtlassianMe>>;
  try {
    sites = sitesForProduct(await fetchAccessibleResources(token.access_token), product);
    me = await fetchAtlassianMe(token.access_token);
  } catch (err) {
    console.error("[Atlassian Callback] Could not read the sites or profile:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: product });
  }
  if (sites.length === 0) return sourcesRedirect({ error: "no_site", provider: product });

  try {
    await recordAtlassianIdentity(userId, me.account_id, me.email);
    const grantId = randomUUID();
    const columns = tokenColumns(token);
    const mine = await prisma.source.findMany({ where: { workspaceId, userId, type: product }, select: { id: true, config: true } });
    const connected: Array<{ id: string; workspaceId: string; reconnected: boolean; site: string }> = [];

    for (const site of sites) {
      const existing = mine.find(s => readAtlassianConfig(s.config).cloudId === site.id);
      const config = {
        cloudId: site.id,
        siteUrl: site.url,
        siteName: site.name,
        atlassianGrantId: grantId,
        atlassianAccountId: me.account_id,
        scope: token.scope ?? "",
      };
      if (existing) {
        const updated = await prisma.source.update({
          where: { id: existing.id },
          data: {
            ...columns,
            refreshToken: columns.refreshToken ?? null,
            status: "idle",
            errorMessage: null,
            config: { ...readAtlassianConfig(existing.config), ...config },
          },
          select: { id: true, workspaceId: true },
        });
        connected.push({ ...updated, reconnected: true, site: site.name });
      } else {
        await assertWithinLimit(workspaceId, "sources");
        const created = await prisma.source.create({
          data: { workspaceId, userId, type: product, name: site.name || PRODUCT_NAME[product], status: "idle", itemsIndexed: 0, ...columns, config },
          select: { id: true, workspaceId: true },
        });
        connected.push({ ...created, reconnected: false, site: site.name });
      }
    }

    for (const s of connected) {
      await logAudit({
        workspaceId,
        userId,
        action: s.reconnected ? "source.reconnect" : "source.connect",
        targetType: "source",
        targetId: s.id,
        details: `${s.reconnected ? "Reconnected" : "Connected"} ${PRODUCT_NAME[product]} site ${s.site}`,
        metadata: { provider: product, refreshable: Boolean(token.refresh_token) },
        request,
      });
      await enqueueSourceSync(s, "connect");
    }
    // One site is the usual case: its setup sheet opens on the Sources page.
    return sourcesRedirect(connected.length === 1 ? { connected: product, sourceId: connected[0].id } : { connected: product });
  } catch (err) {
    if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: product });
    console.error("[Atlassian Callback Error]", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider: product });
  }
}
