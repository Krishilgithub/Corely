/**
 * GET /api/sources/github/callback
 * GitHub redirects here after the user completes the OAuth consent flow.
 * We exchange the authorization code for a permanent access token, save the
 * source to the database, then trigger a background sync.
 */

import { NextResponse, NextRequest } from 'next/server';
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { appUrl } from "@/lib/app-url";
import { verifyOAuthCallback } from "@/lib/oauth-state";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const origin = appUrl();
  // ── Check the user, the state (single use, same user and workspace) and the code ──
  const verified = await verifyOAuthCallback(request.nextUrl.searchParams, "github");
  if (!verified.ok) return verified.response;
  const { code, workspaceId, userId } = verified;

  // ── Exchange code for access token ────────────────────────────
  const clientId = process.env.GITHUB_CLIENT_ID!;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET!;
  const redirectUri = `${origin}/api/sources/github/callback`;

  if (!clientId || !clientSecret) {
    return NextResponse.redirect(`${origin}/dashboard/sources?error=not_configured&provider=github`);
  }

  let accessToken = "";
  try {
    const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });

    if (!tokenResponse.ok) {
      throw new Error(`Token exchange failed (${tokenResponse.status})`);
    }

    const tokenData = await tokenResponse.json();
    if (tokenData.error) {
      throw new Error(`GitHub returned error: ${tokenData.error} - ${tokenData.error_description}`);
    }

    accessToken = tokenData.access_token;
  } catch (error) {
    console.error("[GitHub Callback] Token exchange failed:", (error as Error)?.message);
    return NextResponse.redirect(`${origin}/dashboard/sources?error=token_exchange_failed&provider=github`);
  }

  if (!accessToken) {
    console.error("[GitHub Callback] No access token received.");
    return NextResponse.redirect(`${origin}/dashboard/sources?error=token_exchange_failed&provider=github`);
  }

  // ── Get GitHub user info for display name ─────────────────────
  let login = "GitHub User";
  try {
    const userRes = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.github.v3+json",
        "User-Agent": "Corely-App",
      },
    });
    if (userRes.ok) {
      const userData = await userRes.json();
      login = userData.login || login;
    }
  } catch (err) {
    console.warn("[GitHub Callback] Could not fetch GitHub profile:", (err as Error)?.message);
  }

  // ── Save source with encrypted access token ───────────────────
  const sourceName = `${login} (GitHub)`;

  const source = await prisma.source.create({
    data: {
      workspaceId,
      userId,
      type: "github",
      name: sourceName,
      status: "idle",
      accessToken: encrypt(accessToken),
      refreshToken: null,
      config: {
        login,
        selectedRepos: [], // By default empty, meaning sync logic can either fetch all or wait for config
        lastSyncedAt: null,
        mode: "oauth",
      },
    },
  });

  console.log(`[GitHub Callback] ✅ Source created: ${source.id} — awaiting repo selection`);

  return NextResponse.redirect(`${origin}/dashboard/sources?connected=github&sourceId=${source.id}`);
}
