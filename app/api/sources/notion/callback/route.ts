/**
 * GET /api/sources/notion/callback
 * Notion redirects here after the OAuth consent flow. We exchange the code for an access token,
 * create (or, for the same Notion workspace and user, update) the source, link the owner's Notion
 * identity and queue the first sync (no inline syncing).
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { appUrl } from "@/lib/app-url";
import { logAudit } from "@/lib/audit";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { verifyOAuthCallback, sourcesRedirect } from "@/lib/oauth-state";
import { linkExternalIdentity } from "@/modules/sources/connectors/slack-notion-identity";

export const dynamic = "force-dynamic";

const PROVIDER = "notion";

interface NotionTokenResponse {
  access_token: string;
  bot_id: string;
  workspace_id: string;
  workspace_name: string | null;
  workspace_icon: string | null;
  owner?: {
    type?: string;
    user?: { id?: string; name?: string; person?: { email?: string } };
  };
}

export async function GET(request: NextRequest) {
  try {
    // Checks the user, the state (single use, same user and workspace) and the code.
    const verified = await verifyOAuthCallback(request.nextUrl.searchParams, PROVIDER);
    if (!verified.ok) return verified.response;
    const { code, workspaceId, userId } = verified;

    const clientId = process.env.NOTION_CLIENT_ID;
    const clientSecret = process.env.NOTION_CLIENT_SECRET;
    if (!clientId || !clientSecret) return sourcesRedirect({ error: "not_configured", provider: PROVIDER });

    // Notion uses HTTP Basic auth: base64("clientId:clientSecret").
    const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    let tokenData: NotionTokenResponse;
    try {
      const tokenResponse = await fetch("https://api.notion.com/v1/oauth/token", {
        method: "POST",
        headers: { Authorization: `Basic ${basicAuth}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          grant_type: "authorization_code",
          code,
          redirect_uri: appUrl("/api/sources/notion/callback"),
        }),
      });
      if (!tokenResponse.ok) throw new Error(`Token exchange failed (HTTP ${tokenResponse.status})`);
      tokenData = (await tokenResponse.json()) as NotionTokenResponse;
      if (!tokenData.access_token || !tokenData.workspace_id) throw new Error("Token response is missing the token or workspace");
    } catch (error) {
      console.error("[Notion Callback] Token exchange failed:", (error as Error)?.message);
      return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
    }

    const ownerUser = tokenData.owner?.type === "user" ? tokenData.owner.user : undefined;
    const ownerEmail = ownerUser?.person?.email ?? "";

    // Reconnecting the same Notion workspace updates this user's own source.
    const existing = await prisma.source.findFirst({
      where: { workspaceId, userId, type: "notion", config: { path: ["notionWorkspaceId"], equals: tokenData.workspace_id } },
    });
    if (!existing) {
      try {
        await assertWithinLimit(workspaceId, "sources");
      } catch (err) {
        if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: PROVIDER });
        throw err;
      }
    }

    const notionConfig = {
      notionWorkspaceId: tokenData.workspace_id,
      workspaceName: tokenData.workspace_name,
      workspaceIcon: tokenData.workspace_icon,
      botId: tokenData.bot_id,
      ownerEmail,
    };
    const name = `${tokenData.workspace_name ?? "Notion"} (Notion)`;
    // Notion access tokens do not expire: no refresh token.
    const source = existing
      ? await prisma.source.update({
          where: { id: existing.id },
          data: {
            name,
            status: "idle",
            errorMessage: null,
            accessToken: encrypt(tokenData.access_token),
            config: { ...((existing.config as Record<string, unknown>) ?? {}), ...notionConfig },
          },
        })
      : await prisma.source.create({
          data: {
            workspaceId,
            userId,
            type: "notion",
            name,
            status: "idle",
            accessToken: encrypt(tokenData.access_token),
            refreshToken: null,
            config: notionConfig,
          },
        });

    if (ownerUser?.id) {
      await linkExternalIdentity({ userId, provider: "notion", externalId: ownerUser.id, email: ownerEmail || null, verified: true }).catch(err =>
        console.error("[Notion Callback] Could not link the Notion identity:", (err as Error)?.message)
      );
    }

    await enqueueSourceSync(source, "connect");
    await logAudit({
      workspaceId,
      userId,
      action: existing ? "source.reconnect" : "source.connect",
      targetType: "source",
      targetId: source.id,
      details: `${existing ? "Reconnected" : "Connected"} Notion workspace ${tokenData.workspace_name ?? ""}`.trim(),
      metadata: { provider: PROVIDER, notionWorkspaceId: tokenData.workspace_id },
      request,
    });

    return sourcesRedirect({ connected: PROVIDER, sourceId: source.id });
  } catch (err) {
    console.error("[Notion Callback Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
