/**
 * GET /api/sources/whatsapp/callback — end of Meta Embedded Signup.
 *
 * Exchanges the code for the business token (Noviant's Meta app), reads which WhatsApp Business
 * Accounts were granted (debug_token granular scopes) and their phone numbers, and connects each
 * number (up to 5) as a source through the same path as the manual form: validated against the Graph
 * API, token stored encrypted, app subscribed to the account's webhooks with the source's own callback.
 * Records the Meta user as an ExternalIdentity, then queues the first sync.
 */
import { NextRequest } from "next/server";
import { logAudit } from "@/lib/audit";
import { appUrl } from "@/lib/app-url";
import { verifyOAuthCallback, sourcesRedirect } from "@/lib/oauth-state";
import { LimitExceededError } from "@/lib/billing/limits";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { exchangeEmbeddedSignupCode, grantedWabas, listWabaPhoneNumbers, whatsappMetaApp } from "@/modules/sources/connectors/whatsapp-api";
import { connectWhatsappNumber, WhatsappConnectError } from "@/modules/sources/connectors/whatsapp";
import { recordExternalIdentity } from "@/modules/sources/connectors/zendesk-intercom-common";

export const dynamic = "force-dynamic";

const PROVIDER = "whatsapp";
const MAX_NUMBERS = 5;

export async function GET(request: NextRequest) {
  const verified = await verifyOAuthCallback(request.nextUrl.searchParams, PROVIDER);
  if (!verified.ok) return verified.response;
  const { code, workspaceId, userId } = verified;
  if ((verified.state.data as { mode?: string } | null)?.mode !== "embedded") return sourcesRedirect({ error: "invalid_state", provider: PROVIDER });

  const app = whatsappMetaApp();
  if (!app.appId || !app.appSecret) return sourcesRedirect({ error: "not_configured", provider: PROVIDER });

  let token: { access_token: string; expires_in?: number };
  let wabaIds: string[];
  let metaUserId: string | null;
  try {
    token = await exchangeEmbeddedSignupCode(code, appUrl("/api/sources/whatsapp/callback"));
    ({ wabaIds, userId: metaUserId } = await grantedWabas(token.access_token));
  } catch (err) {
    console.error("[WhatsApp Callback] Token exchange failed:", err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "token_exchange_failed", provider: PROVIDER });
  }
  if (wabaIds.length === 0) return sourcesRedirect({ error: "access_denied", provider: PROVIDER });

  try {
    if (metaUserId) await recordExternalIdentity(userId, "meta", metaUserId, null);
    let connected = 0;
    let lastSourceId: string | null = null;
    for (const wabaId of wabaIds) {
      const numbers = await listWabaPhoneNumbers({ token: token.access_token, appSecret: app.appSecret }, wabaId);
      for (const phone of numbers) {
        if (connected >= MAX_NUMBERS) break;
        const result = await connectWhatsappNumber({
          workspaceId,
          userId,
          token: token.access_token,
          phoneNumberId: phone.id,
          wabaId,
          appSecret: null,
          connection: "embedded",
          tokenExpiresInSeconds: token.expires_in ?? null,
          phone,
        });
        connected++;
        await logAudit({
          workspaceId,
          userId,
          action: result.created ? "source.connect" : "source.reconnect",
          targetType: "source",
          targetId: result.source.id,
          details: `${result.created ? "Connected" : "Reconnected"} WhatsApp Business number ${phone.display_phone_number ?? phone.id} (Embedded Signup)`,
          metadata: { provider: PROVIDER, connection: "embedded", webhook: result.webhook.status, platform: phone.platform_type ?? null },
          request,
        });
        await enqueueSourceSync(result.source, "connect");
        lastSourceId = result.source.id;
      }
    }
    if (connected === 0) return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
    return sourcesRedirect(connected === 1 && lastSourceId ? { connected: PROVIDER, sourceId: lastSourceId } : { connected: PROVIDER });
  } catch (err) {
    if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: PROVIDER });
    console.error("[WhatsApp Callback Error]", err instanceof WhatsappConnectError ? err.message : err instanceof Error ? err.message : err);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
