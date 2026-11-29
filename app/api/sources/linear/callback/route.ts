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
    const verified = await verifyOAuthCallback(request.nextUrl.searchParams, "linear");
    if (!verified.ok) return verified.response;
    const { code, workspaceId, userId } = verified;

    const clientId = process.env.LINEAR_CLIENT_ID;
    const clientSecret = process.env.LINEAR_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      console.error("[Linear Callback] Missing LINEAR_CLIENT_ID or LINEAR_CLIENT_SECRET");
      return NextResponse.redirect(`${dashboardUrl}?error=not_configured&provider=linear`);
    }

    // Exchange code for access token
    const tokenRes = await fetch("https://api.linear.app/oauth/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: `${origin}/api/sources/linear/callback`,
        grant_type: "authorization_code",
      }),
    });

    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      console.error("[Linear Callback] Token exchange failed:", tokenData?.error);
      return NextResponse.redirect(`${dashboardUrl}?error=token_exchange_failed&provider=linear`);
    }

    const { access_token } = tokenData;

    // Fetch organization info to set the source name
    const orgRes = await fetch("https://api.linear.app/graphql", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${access_token}`,
      },
      body: JSON.stringify({
        query: `query { organization { name } }`,
      }),
    });

    const orgData = await orgRes.json();
    const orgName = orgData?.data?.organization?.name || "Linear Workspace";

    // Reconnecting updates this user's own Linear source; it never overwrites a
    // source someone else connected.
    const existing = await prisma.source.findFirst({
      where: { workspaceId, userId, type: "linear" }
    });

    const { encrypt } = await import("@/lib/crypto");
    const encryptedToken = encrypt(access_token);

    if (existing) {
      await prisma.source.update({
        where: { id: existing.id },
        data: {
          accessToken: encryptedToken,
          name: orgName,
          // Reconnecting restores access; it doesn't sync. Keep the last real sync time.
          status: "idle",
          errorMessage: null,
        }
      });
    } else {
      await prisma.source.create({
        data: {
          workspaceId,
          userId,
          type: "linear",
          name: orgName,
          // Not synced yet: the Sources page shows "Never synced" and a Sync now button.
          status: "idle",
          itemsIndexed: 0,
          accessToken: encryptedToken,
        },
      });
    }

    return NextResponse.redirect(`${dashboardUrl}?connected=linear`);
  } catch (err) {
    console.error("[Linear Callback Error]", (err as Error)?.message);
    return NextResponse.redirect(`${dashboardUrl}?error=connect_failed&provider=linear`);
  }
}
