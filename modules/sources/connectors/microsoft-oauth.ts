/**
 * Connect, callback and admin-consent flows of the Microsoft 365 connectors. One Entra app and ONE
 * redirect URI (`${appUrl()}/api/sources/microsoft/callback`) serve all four products; the product
 * travels in the server-side OAuth state (lib/oauth-state), never in the URL Microsoft echoes back.
 *
 *  connect:  sources:write → product → PKCE verifier (encrypted in the state row) → Microsoft consent
 *            with the product's delegated scopes + offline_access.
 *  callback: state/user check (provider = the source type, e.g. microsoft_teams) → admin-consent
 *            errors (AADSTS90094/65001) → code + PKCE exchange → required scopes granted? → /me →
 *            update this user's existing source for the same Entra account, or plan check + create
 *            (tokens encrypted, tenant id stored) → ExternalIdentity (provider "microsoft") → audit →
 *            queue the first sync.
 *  admin consent: a tenant admin approves every Noviant permission for their organization
 *            (/{tenant}/v2.0/adminconsent), then continues to the normal connect.
 */
import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { appUrl } from "@/lib/app-url";
import { logAudit } from "@/lib/audit";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { sha256 } from "@/lib/rate-limit";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { beginOAuthConnect, consumeOAuthState, sourcesRedirect, verifyOAuthCallback } from "@/lib/oauth-state";
import {
  accountEmail,
  buildAdminConsentUrl,
  buildAuthorizeUrl,
  CALLBACK_PATH,
  decodeIdTokenClaims,
  exchangeCode,
  GraphClient,
  isAdminConsentDescription,
  isMicrosoftProduct,
  microsoftCredentials,
  MicrosoftTokenError,
  MICROSOFT_PRODUCTS,
  missingScopes,
  newPkce,
  normalizeScopes,
  productScopes,
  upsertMicrosoftIdentity,
  type MicrosoftProduct,
  type MicrosoftSourceType,
} from "./microsoft-graph";
import { newClientState } from "./microsoft-subscriptions";

/** OAuth-state provider for the admin-consent round trip (no tokens come back from it). */
export const ADMIN_CONSENT_PROVIDER = "microsoft_admin_consent";
/** Shown when the product is missing or unknown. */
const FALLBACK_PROVIDER = "microsoft_outlook";

function productFrom(value: string | null): MicrosoftProduct | null {
  return isMicrosoftProduct(value) ? value : null;
}

// ── connect ──────────────────────────────────────────────────────────────────

export async function startMicrosoftConnect(request: NextRequest): Promise<NextResponse> {
  const product = productFrom(request.nextUrl.searchParams.get("product"));
  if (!product) return sourcesRedirect({ error: "connect_failed", provider: FALLBACK_PROVIDER });
  const provider = MICROSOFT_PRODUCTS[product].type;
  try {
    const creds = microsoftCredentials();
    if (!creds) {
      console.error("[Microsoft Connect] MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET are not set");
      return sourcesRedirect({ error: "not_configured", provider });
    }
    const pkce = newPkce();
    const begun = await beginOAuthConnect(provider, { data: { product, codeVerifier: encrypt(pkce.verifier) } });
    if (!begun.ok) return begun.response;
    const url = buildAuthorizeUrl({
      clientId: creds.clientId,
      redirectUri: appUrl(CALLBACK_PATH),
      scopes: productScopes(product),
      state: begun.state,
      codeChallenge: pkce.challenge,
    });
    return NextResponse.redirect(url);
  } catch (err) {
    console.error("[Microsoft Connect Error]", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider });
  }
}

export async function startMicrosoftAdminConsent(request: NextRequest): Promise<NextResponse> {
  const product = productFrom(request.nextUrl.searchParams.get("product")) ?? "teams";
  const provider = MICROSOFT_PRODUCTS[product].type;
  const creds = microsoftCredentials();
  if (!creds) return sourcesRedirect({ error: "not_configured", provider });
  const tenant = request.nextUrl.searchParams.get("tenant");
  const begun = await beginOAuthConnect(ADMIN_CONSENT_PROVIDER, { data: { product } });
  if (!begun.ok) return begun.response;
  return NextResponse.redirect(buildAdminConsentUrl({ clientId: creds.clientId, redirectUri: appUrl(CALLBACK_PATH), state: begun.state, tenant }));
}

// ── callback ─────────────────────────────────────────────────────────────────

/** Which flow a returned state belongs to (read without consuming it; it is consumed by the checks below). */
async function stateProvider(state: string | null): Promise<string | null> {
  if (!state || state.length > 256) return null;
  const row = await prisma.oAuthState.findUnique({ where: { stateHash: sha256(state) }, select: { provider: true } });
  if (!row) return null;
  const known = row.provider === ADMIN_CONSENT_PROVIDER || Object.values(MICROSOFT_PRODUCTS).some(p => p.type === row.provider);
  return known ? row.provider : null;
}

export async function completeMicrosoftCallback(request: NextRequest): Promise<NextResponse> {
  const params = request.nextUrl.searchParams;
  const provider = await stateProvider(params.get("state"));
  if (provider === ADMIN_CONSENT_PROVIDER) return completeAdminConsent(request);

  const effective = provider ?? FALLBACK_PROVIDER;
  const adminConsentNeeded = !!params.get("error") && isAdminConsentDescription(params.get("error_description"));
  const verified = await verifyOAuthCallback(params, effective);
  if (!verified.ok) return adminConsentNeeded ? sourcesRedirect({ error: "admin_consent_required", provider: effective }) : verified.response;

  try {
    return await finishConnect(request, effective as MicrosoftSourceType, verified);
  } catch (err) {
    if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: effective });
    console.error("[Microsoft Callback] Failed:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider: effective });
  }
}

async function finishConnect(
  request: NextRequest,
  provider: MicrosoftSourceType,
  verified: { code: string; userId: string; workspaceId: string; state: { data: Prisma.JsonValue } }
): Promise<NextResponse> {
  const { code, userId, workspaceId } = verified;
  const data = (verified.state.data ?? {}) as { product?: unknown; codeVerifier?: unknown };
  const product = isMicrosoftProduct(data.product) ? data.product : null;
  if (!product || MICROSOFT_PRODUCTS[product].type !== provider || typeof data.codeVerifier !== "string") {
    return sourcesRedirect({ error: "invalid_state", provider });
  }
  if (!microsoftCredentials()) return sourcesRedirect({ error: "not_configured", provider });
  const info = MICROSOFT_PRODUCTS[product];

  let tokens;
  try {
    tokens = await exchangeCode({ code, codeVerifier: decrypt(data.codeVerifier), redirectUri: appUrl(CALLBACK_PATH), scopes: productScopes(product) });
  } catch (err) {
    if (err instanceof MicrosoftTokenError && err.adminConsent) return sourcesRedirect({ error: "admin_consent_required", provider });
    console.error("[Microsoft Callback] Token exchange failed:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider });
  }
  if (!tokens.refresh_token) return sourcesRedirect({ error: "token_exchange_failed", provider });

  // Consent can be partial (an admin-only scope the tenant has not approved): name it.
  const missing = missingScopes(tokens.scope, info.readScopes);
  if (missing.length) {
    const needsAdmin = missing.some(s => info.adminScopes.includes(s));
    return sourcesRedirect({ error: needsAdmin ? "admin_consent_required" : "scope_denied", provider });
  }

  const claims = decodeIdTokenClaims(tokens.id_token);
  const accessToken = tokens.access_token;
  const graph = new GraphClient({ getToken: async () => accessToken });
  const me = await graph.get<{ id: string; displayName?: string | null; mail?: string | null; userPrincipalName?: string | null }>(
    "/me?$select=id,displayName,mail,userPrincipalName"
  );
  const email = accountEmail({ mail: me.mail ?? null, userPrincipalName: me.userPrincipalName ?? null });
  const tenantId = typeof claims.tid === "string" ? claims.tid : null;
  const scopes = normalizeScopes(tokens.scope);
  const tokenData = {
    accessToken: encrypt(accessToken),
    refreshToken: encrypt(tokens.refresh_token),
    tokenExpiry: new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000),
  };
  const account = {
    product,
    tenantId,
    microsoftUserId: me.id,
    email,
    userPrincipalName: me.userPrincipalName ?? null,
    displayName: me.displayName ?? null,
    scopes,
  };

  const existing = await prisma.source.findFirst({
    where: { workspaceId, userId, type: provider, config: { path: ["microsoftUserId"], equals: me.id } },
    select: { id: true, workspaceId: true, config: true },
  });
  let source: { id: string; workspaceId: string };
  if (existing) {
    const config = (existing.config ?? {}) as Record<string, unknown>;
    source = await prisma.source.update({
      where: { id: existing.id },
      data: {
        ...tokenData,
        status: "idle",
        errorMessage: null,
        config: {
          ...config,
          ...account,
          notificationSecret: typeof config.notificationSecret === "string" ? config.notificationSecret : encrypt(newClientState()),
        } as Prisma.InputJsonObject,
      },
      select: { id: true, workspaceId: true },
    });
  } else {
    await assertWithinLimit(workspaceId, "sources");
    source = await prisma.source.create({
      data: {
        workspaceId,
        userId,
        type: provider,
        name: `${email ?? me.displayName ?? "Microsoft 365"} (${info.label})`.slice(0, 200),
        status: "idle",
        ...tokenData,
        config: { ...account, notificationSecret: encrypt(newClientState()) } as Prisma.InputJsonObject,
      },
      select: { id: true, workspaceId: true },
    });
  }

  const edov = claims.xms_edov;
  await upsertMicrosoftIdentity(userId, { id: me.id, email }, { emailVerified: edov === true || edov === "true" || edov === 1 || edov === "1" }).catch(err =>
    console.warn("[Microsoft Callback] Could not record the Microsoft identity:", err instanceof Error ? err.message : err)
  );
  await logAudit({
    workspaceId,
    userId,
    action: existing ? "source.reconnect" : "source.connect",
    targetType: "source",
    targetId: source.id,
    details: `${existing ? "Reconnected" : "Connected"} ${info.label}${email ? ` (${email})` : ""}`,
    metadata: { provider, tenantId, scopes },
    request,
  });
  try {
    await enqueueSourceSync(source, "connect");
  } catch (err) {
    // The scheduler picks the source up on its next tick (nextSyncAt is empty).
    console.error("[Microsoft Callback] Could not queue the first sync:", err instanceof Error ? err.message : err);
  }
  return sourcesRedirect({ connected: provider, sourceId: source.id });
}

/**
 * Return from /adminconsent: `admin_consent=True&tenant=…` or `error=…`. The state must be one this
 * same signed-in user started; then the person continues to the normal connect for the product.
 */
async function completeAdminConsent(request: NextRequest): Promise<NextResponse> {
  const params = request.nextUrl.searchParams;
  let user;
  try {
    user = await requirePermission(Permissions.SOURCES_WRITE);
  } catch {
    return sourcesRedirect({ error: "forbidden", provider: MICROSOFT_PRODUCTS.teams.type });
  }
  const row = await consumeOAuthState(params.get("state"), ADMIN_CONSENT_PROVIDER);
  const data = (row?.data ?? {}) as { product?: unknown };
  const product: MicrosoftProduct = isMicrosoftProduct(data.product) ? data.product : "teams";
  const provider = MICROSOFT_PRODUCTS[product].type;
  if (!row || row.userId !== user.id || row.workspaceId !== user.workspaceId) return sourcesRedirect({ error: "invalid_state", provider });
  if (params.get("error") || params.get("admin_consent")?.toLowerCase() !== "true") {
    return sourcesRedirect({ error: "admin_consent_required", provider });
  }
  await logAudit({
    workspaceId: user.workspaceId,
    userId: user.id,
    action: "source.admin_consent",
    targetType: "source",
    details: `Microsoft 365 admin consent granted for tenant ${params.get("tenant")?.slice(0, 64) ?? "unknown"}`,
    metadata: { provider, tenant: params.get("tenant")?.slice(0, 64) ?? null },
    request,
  });
  return new NextResponse(null, { status: 307, headers: { Location: `/api/sources/microsoft/connect?product=${product}` } });
}
