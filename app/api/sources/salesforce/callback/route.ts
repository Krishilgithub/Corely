/**
 * GET /api/sources/salesforce/callback — end of the Salesforce OAuth flow (CON-19).
 *
 * Exchanges the code with the PKCE verifier saved by the connect route (token signature, instance and
 * identity URLs are checked in requestSalesforceToken), reads who connected and which org, records the
 * ExternalIdentity (org id + user id, email), stores the tokens encrypted with the instance URL, and
 * queues the first sync. Reconnecting updates this user's own source for the same org. Salesforce does
 * not push changes to Noviant, so the source polls every 30 minutes.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { decrypt, encrypt } from "@/lib/crypto";
import { logAudit } from "@/lib/audit";
import { verifyOAuthCallback, sourcesRedirect } from "@/lib/oauth-state";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import {
  requestSalesforceToken,
  salesforceIdentity,
  salesforceOrigin,
  salesforceApiVersion,
  type SalesforceIdentity,
  type SalesforceTokenResponse,
} from "@/modules/sources/connectors/salesforce-client";
import { recordSalesforceIdentity } from "@/modules/sources/connectors/salesforce";

export const dynamic = "force-dynamic";

const PROVIDER = "salesforce";
const POLL_MINUTES = 30;

export async function GET(request: NextRequest) {
  // Checks the user, the state (single use, same user and workspace) and the code.
  const verified = await verifyOAuthCallback(request.nextUrl.searchParams, PROVIDER);
  if (!verified.ok) return verified.response;
  const { code, workspaceId, userId, state } = verified;

  if (!process.env.SALESFORCE_CLIENT_ID || !process.env.SALESFORCE_CLIENT_SECRET) {
    console.error("[Salesforce Callback] Missing SALESFORCE_CLIENT_ID or SALESFORCE_CLIENT_SECRET");
    return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
  }

  const data = (state.data ?? {}) as { pkce?: unknown; loginUrl?: unknown };
  const loginUrl = salesforceOrigin(typeof data.loginUrl === "string" ? data.loginUrl : null);
  let verifier: string | null = null;
  try {
    verifier = typeof data.pkce === "string" ? decrypt(data.pkce) : null;
  } catch {
    verifier = null;
  }
  if (!loginUrl || !verifier) return sourcesRedirect({ error: "invalid_state", provider: PROVIDER });

  let token: SalesforceTokenResponse;
  let identity: SalesforceIdentity;
  try {
    token = await requestSalesforceToken(loginUrl, {
      grant_type: "authorization_code",
      code,
      redirect_uri: appUrl("/api/sources/salesforce/callback"),
      code_verifier: verifier,
    });
    identity = await salesforceIdentity(token);
  } catch (err) {
    console.error("[Salesforce Callback] Token exchange failed:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }

  const instanceUrl = new URL(token.instance_url).origin;
  const orgId = identity.organization_id;

  // The org's name, for the source label (falls back to the instance host).
  let orgName = new URL(instanceUrl).hostname.split(".")[0];
  try {
    const res = await fetch(`${instanceUrl}/services/data/${salesforceApiVersion()}/query?q=${encodeURIComponent("SELECT Name FROM Organization")}`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${token.access_token}` },
    });
    const body = (await res.json().catch(() => ({}))) as { records?: Array<{ Name?: string }> };
    if (res.ok && body.records?.[0]?.Name) orgName = body.records[0].Name;
  } catch {
    // keep the host name
  }

  try {
    await recordSalesforceIdentity(userId, orgId, identity.user_id, identity.email);

    // Reconnecting updates this user's own source for this org; it never touches someone else's.
    const mine = await prisma.source.findMany({
      where: { workspaceId, userId, type: PROVIDER },
      select: { id: true, workspaceId: true, config: true },
    });
    const existing = mine.find(s => (s.config as { salesforceOrgId?: unknown } | null)?.salesforceOrgId === orgId);

    const orgConfig = {
      salesforceOrgId: orgId,
      salesforceOrgName: orgName,
      salesforceUserId: identity.user_id,
      instanceUrl,
      loginUrl,
      scopes: (token.scope ?? "").split(/\s+/).filter(Boolean),
    };
    const tokens = {
      accessToken: encrypt(token.access_token),
      // Without refresh_token (scope not granted) the connection stops at the first session timeout.
      refreshToken: token.refresh_token ? encrypt(token.refresh_token) : null,
      tokenExpiry: null,
    };
    let source: { id: string; workspaceId: string };
    if (existing) {
      source = await prisma.source.update({
        where: { id: existing.id },
        data: {
          ...tokens,
          name: orgName,
          status: "idle",
          errorMessage: null,
          config: { ...((existing.config ?? {}) as Record<string, unknown>), ...orgConfig },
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
          name: orgName,
          status: "idle",
          itemsIndexed: 0,
          syncIntervalMinutes: POLL_MINUTES,
          ...tokens,
          config: orgConfig,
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
      details: `${existing ? "Reconnected" : "Connected"} Salesforce org ${orgName}`,
      metadata: { provider: PROVIDER, orgId, refreshable: Boolean(token.refresh_token) },
      request,
    });
    await enqueueSourceSync(source, "connect");
    return sourcesRedirect({ connected: PROVIDER, sourceId: source.id });
  } catch (err) {
    if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: PROVIDER });
    console.error("[Salesforce Callback Error]", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
