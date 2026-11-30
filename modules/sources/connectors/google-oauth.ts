/**
 * The connect and callback routes of the three Google connectors (Drive, Gmail, Calendar) share
 * one flow; each route file only supplies its provider, scopes and how to name the source.
 *
 *  connect:  sources:write + plan check → single-use state (lib/oauth-state) → Google consent.
 *  callback: state/user check → plan check → code exchange → required scopes granted? →
 *            create the source (tokens encrypted) → ExternalIdentity → audit → queue the first sync.
 */
import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { appUrl } from "@/lib/app-url";
import { logAudit } from "@/lib/audit";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { beginOAuthConnect, sourcesRedirect, verifyOAuthCallback } from "@/lib/oauth-state";
import {
  createGoogleOAuthClient,
  fetchGoogleAccount,
  googleOAuthCredentials,
  upsertGoogleIdentity,
  type GoogleProduct,
} from "./google-auth";

type OAuth2Client = ReturnType<typeof createGoogleOAuthClient>;

const IDENTITY_SCOPES = [
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
];

export interface GoogleConnector {
  /** Provider key in OAuth state and redirects; also the Source.type. */
  provider: "google_drive" | "gmail" | "google_calendar";
  product: GoogleProduct;
  callbackPath: string;
  /** The product scope(s); the identity scopes are added. All must be granted. */
  scopes: string[];
  /** Name and config of the new source. */
  describe: (input: { client: OAuth2Client; email: string | null; name: string | null }) => Promise<{
    name: string;
    config: Prisma.InputJsonObject;
  }>;
  /** Delay before the first sync (Drive waits so the folder picker can be used first). */
  firstSyncDelayMs?: number;
}

export async function startGoogleConnect(connector: GoogleConnector): Promise<NextResponse> {
  const provider = connector.provider;
  try {
    if (!googleOAuthCredentials(connector.product)) {
      console.error(`[${connector.product} Connect] Google OAuth client id/secret are not set`);
      return sourcesRedirect({ error: "not_configured", provider });
    }
    const begun = await beginOAuthConnect(provider);
    if (!begun.ok) return begun.response;
    try {
      await assertWithinLimit(begun.user.workspaceId, "sources");
    } catch (err) {
      if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider });
      throw err;
    }

    const client = createGoogleOAuthClient(connector.product, appUrl(connector.callbackPath));
    const authUrl = client.generateAuthUrl({
      access_type: "offline",
      prompt: "consent", // always returns a refresh token
      scope: [...connector.scopes, ...IDENTITY_SCOPES],
      state: begun.state,
    });
    return NextResponse.redirect(authUrl);
  } catch (err) {
    console.error(`[${connector.product} Connect Error]`, err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider });
  }
}

/** Every required scope appears in the space-separated list Google returned. */
export function hasScopes(granted: string | null | undefined, required: string[]): boolean {
  const set = new Set((granted ?? "").split(/\s+/).filter(Boolean));
  return required.every(s => set.has(s));
}

export async function completeGoogleConnect(request: NextRequest, connector: GoogleConnector): Promise<NextResponse> {
  const verified = await verifyOAuthCallback(request.nextUrl.searchParams, connector.provider);
  if (!verified.ok) return verified.response;
  try {
    return await finishConnect(request, connector, verified);
  } catch (err) {
    console.error(`[${connector.product} Callback] Failed:`, err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider: connector.provider });
  }
}

async function finishConnect(
  request: NextRequest,
  connector: GoogleConnector,
  { code, workspaceId, userId }: { code: string; workspaceId: string; userId: string }
): Promise<NextResponse> {
  const provider = connector.provider;

  if (!googleOAuthCredentials(connector.product)) return sourcesRedirect({ error: "not_configured", provider });

  try {
    await assertWithinLimit(workspaceId, "sources");
  } catch (err) {
    if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider });
    throw err;
  }

  const client = createGoogleOAuthClient(connector.product, appUrl(connector.callbackPath));
  let tokens;
  try {
    tokens = (await client.getToken(code)).tokens;
  } catch (err) {
    console.error(`[${connector.product} Callback] Token exchange failed:`, err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider });
  }
  if (!tokens.refresh_token) {
    return sourcesRedirect({ error: "no_refresh_token", provider });
  }
  // Google lets people untick scopes on the consent screen; without the product scope nothing can sync.
  if (tokens.scope && !hasScopes(tokens.scope, connector.scopes)) {
    return sourcesRedirect({ error: "scope_denied", provider });
  }

  client.setCredentials(tokens);
  let account: { id: string | null; email: string | null; name: string | null } = { id: null, email: null, name: null };
  try {
    account = await fetchGoogleAccount(client);
  } catch (err) {
    console.warn(`[${connector.product} Callback] Could not read the Google account:`, err instanceof Error ? err.message : err);
  }

  const { name, config } = await connector.describe({ client, email: account.email, name: account.name });
  const source = await prisma.source.create({
    data: {
      workspaceId,
      userId,
      type: provider,
      name: name.slice(0, 200),
      status: "idle",
      accessToken: tokens.access_token ? encrypt(tokens.access_token) : null,
      refreshToken: encrypt(tokens.refresh_token),
      tokenExpiry: tokens.expiry_date ? new Date(tokens.expiry_date) : null,
      config: { ...config, ...(account.email ? { email: account.email } : {}) },
    },
    select: { id: true, workspaceId: true },
  });

  await upsertGoogleIdentity(userId, account).catch(err =>
    console.warn(`[${connector.product} Callback] Could not record the Google identity:`, err instanceof Error ? err.message : err)
  );
  await logAudit({
    workspaceId,
    userId,
    action: "source.connect",
    targetType: "source",
    targetId: source.id,
    details: `Connected ${connector.product}${account.email ? ` (${account.email})` : ""}`,
    metadata: { provider },
    request,
  });

  try {
    await enqueueSourceSync(source, "connect", {
      runAt: connector.firstSyncDelayMs ? new Date(Date.now() + connector.firstSyncDelayMs) : undefined,
    });
  } catch (err) {
    // The scheduler picks the source up on its next tick (nextSyncAt is empty).
    console.error(`[${connector.product} Callback] Could not queue the first sync:`, err instanceof Error ? err.message : err);
  }

  return sourcesRedirect({ connected: provider, sourceId: source.id });
}
