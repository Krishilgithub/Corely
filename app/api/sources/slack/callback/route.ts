import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { verifyOAuthCallback } from "@/lib/oauth-state";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const origin = appUrl();
  const dashboardUrl = `${origin}/dashboard/sources`;

  try {
    // Checks the user, the state (single use, same user and workspace) and the code.
    const verified = await verifyOAuthCallback(request.nextUrl.searchParams, "slack");
    if (!verified.ok) return verified.response;
    const { code, workspaceId, userId } = verified;

    const clientId = process.env.SLACK_CLIENT_ID;
    const clientSecret = process.env.SLACK_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      console.error("[Slack Callback] Missing SLACK_CLIENT_ID or SLACK_CLIENT_SECRET");
      return NextResponse.redirect(`${dashboardUrl}?error=not_configured&provider=slack`);
    }

    // Exchange code for access token
    const tokenRes = await fetch("https://slack.com/api/oauth.v2.access", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: `${origin}/api/sources/slack/callback`,
      }),
    });

    const tokenData = await tokenRes.json();
    if (!tokenData.ok) {
      console.error("[Slack Callback] Token exchange failed:", tokenData?.error);
      return NextResponse.redirect(`${dashboardUrl}?error=token_exchange_failed&provider=slack`);
    }

    const { access_token, team } = tokenData;

    // Reconnecting updates this user's own source for the same Slack team; it never
    // overwrites a source someone else connected.
    const existing = await prisma.source.findFirst({
      where: {
        workspaceId,
        userId,
        type: "slack",
        ...(team?.id ? { config: { path: ["teamId"], equals: team.id } } : {}),
      },
    });

    const { encrypt } = await import("@/lib/crypto");
    const encryptedToken = encrypt(access_token);

    if (existing) {
      await prisma.source.update({
        where: { id: existing.id },
        data: {
          accessToken: encryptedToken,
          name: team?.name || "Slack Workspace",
          // Reconnecting restores access; it doesn't sync. Keep the last real sync time.
          status: "idle",
          errorMessage: null,
          // Merge so a reconnect keeps settings such as who can see the source.
          config: { ...((existing.config as Record<string, unknown>) ?? {}), teamId: team?.id },
        }
      });
    } else {
      await prisma.source.create({
        data: {
          workspaceId,
          userId,
          type: "slack",
          name: team?.name || "Slack Workspace",
          // Not synced yet: the Sources page shows "Never synced" and a Sync now button.
          status: "idle",
          itemsIndexed: 0,
          accessToken: encryptedToken,
          config: { teamId: team?.id }
        },
      });
    }

    return NextResponse.redirect(`${dashboardUrl}?connected=slack`);
  } catch (err) {
    console.error("[Slack Callback Error]", (err as Error)?.message);
    return NextResponse.redirect(`${dashboardUrl}?error=connect_failed&provider=slack`);
  }
}
