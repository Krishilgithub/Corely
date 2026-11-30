import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { encrypt } from "@/lib/crypto";
import { logAudit } from "@/lib/audit";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { verifyOAuthCallback, sourcesRedirect } from "@/lib/oauth-state";
import { SlackClient, type SlackUser } from "@/modules/sources/connectors/slack-api";
import { linkExternalIdentity } from "@/modules/sources/connectors/slack-notion-identity";

export const dynamic = "force-dynamic";

const PROVIDER = "slack";

interface SlackOAuthResponse {
  ok: boolean;
  error?: string;
  access_token?: string;
  token_type?: string;
  scope?: string;
  bot_user_id?: string;
  app_id?: string;
  team?: { id?: string; name?: string } | null;
  enterprise?: { id?: string; name?: string } | null;
  authed_user?: { id?: string };
}

export async function GET(request: NextRequest) {
  try {
    // Checks the user, the state (single use, same user and workspace) and the code.
    const verified = await verifyOAuthCallback(request.nextUrl.searchParams, PROVIDER);
    if (!verified.ok) return verified.response;
    const { code, workspaceId, userId } = verified;

    const clientId = process.env.SLACK_CLIENT_ID;
    const clientSecret = process.env.SLACK_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      console.error("[Slack Callback] Missing SLACK_CLIENT_ID or SLACK_CLIENT_SECRET");
      return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
    }

    const tokenRes = await fetch("https://slack.com/api/oauth.v2.access", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: appUrl("/api/sources/slack/callback"),
      }),
    });
    const tokenData = (await tokenRes.json().catch(() => ({ ok: false, error: `HTTP ${tokenRes.status}` }))) as SlackOAuthResponse;
    if (!tokenData.ok || !tokenData.access_token || !tokenData.team?.id) {
      console.error("[Slack Callback] Token exchange failed:", tokenData?.error ?? "no bot token");
      return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
    }
    const team = tokenData.team;

    // Reconnecting updates this user's own source for the same Slack team; it never
    // overwrites a source someone else connected.
    const existing = await prisma.source.findFirst({
      where: { workspaceId, userId, type: "slack", config: { path: ["teamId"], equals: team.id } },
    });

    if (!existing) {
      try {
        await assertWithinLimit(workspaceId, "sources");
      } catch (err) {
        if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: PROVIDER });
        throw err;
      }
    }

    const slackConfig = {
      teamId: team.id,
      teamName: team.name ?? null,
      enterpriseId: tokenData.enterprise?.id ?? null,
      botUserId: tokenData.bot_user_id ?? null,
      appId: tokenData.app_id ?? null,
      // Granted bot scopes: the connector only lists conversation types it may read.
      scope: tokenData.scope ?? "",
    };
    const encryptedToken = encrypt(tokenData.access_token);
    const name = team.name || "Slack Workspace";

    const source = existing
      ? await prisma.source.update({
          where: { id: existing.id },
          data: {
            accessToken: encryptedToken,
            name,
            // Reconnecting restores access; the queued sync updates status. Keep the last real sync time.
            status: "idle",
            errorMessage: null,
            // Merge so a reconnect keeps settings such as who can see the source.
            config: { ...((existing.config as Record<string, unknown>) ?? {}), ...slackConfig },
          },
        })
      : await prisma.source.create({
          data: {
            workspaceId,
            userId,
            type: "slack",
            name,
            status: "idle",
            itemsIndexed: 0,
            accessToken: encryptedToken,
            config: slackConfig,
          },
        });

    // The connecting person proved who they are in Slack: link their Slack user to them (CON-02).
    const slackUserId = tokenData.authed_user?.id;
    if (slackUserId) {
      let email: string | null = null;
      try {
        const res = await new SlackClient({ token: tokenData.access_token, retry: { retries: 1 } }).call<{ user?: SlackUser }>("users.info", { user: slackUserId });
        email = res.user?.profile?.email ?? null;
      } catch {
        // users:read.email missing or Slack hiccup: the id alone still links restricted documents.
      }
      await linkExternalIdentity({ userId, provider: "slack", externalId: slackUserId, email, verified: true }).catch(err =>
        console.error("[Slack Callback] Could not link the Slack identity:", (err as Error)?.message)
      );
    }

    await enqueueSourceSync(source, "connect");
    await logAudit({
      workspaceId,
      userId,
      action: existing ? "source.reconnect" : "source.connect",
      targetType: "source",
      targetId: source.id,
      details: `${existing ? "Reconnected" : "Connected"} Slack workspace ${name}`,
      metadata: { provider: PROVIDER, teamId: team.id },
      request,
    });

    return sourcesRedirect({ connected: PROVIDER, sourceId: source.id });
  } catch (err) {
    console.error("[Slack Callback Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
