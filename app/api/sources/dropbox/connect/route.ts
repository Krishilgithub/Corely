/**
 * GET /api/sources/dropbox/connect — start the Dropbox OAuth flow (needs sources:write).
 * Asks for offline access (a refresh token) and the read scopes the connector uses.
 * Redirect URI: ${appUrl()}/api/sources/dropbox/callback (register it in the Dropbox App Console).
 */
import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";
import { DROPBOX_OAUTH, isOAuthConfigured } from "@/modules/sources/connectors/asana-dropbox-box-oauth";
import { DROPBOX_SCOPES } from "@/modules/sources/connectors/dropbox-webhooks";

export const dynamic = "force-dynamic";

const PROVIDER = "dropbox";

export async function GET() {
  try {
    if (!isOAuthConfigured(DROPBOX_OAUTH)) {
      console.error("[Dropbox Connect] DROPBOX_APP_KEY or DROPBOX_APP_SECRET is not set");
      return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
    }
    const begun = await beginOAuthConnect(PROVIDER);
    if (!begun.ok) return begun.response;

    const authUrl = new URL("https://www.dropbox.com/oauth2/authorize");
    authUrl.searchParams.set("client_id", process.env.DROPBOX_APP_KEY!.trim());
    authUrl.searchParams.set("redirect_uri", appUrl("/api/sources/dropbox/callback"));
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("token_access_type", "offline");
    authUrl.searchParams.set("scope", DROPBOX_SCOPES.join(" "));
    authUrl.searchParams.set("state", begun.state);
    return NextResponse.redirect(authUrl.toString());
  } catch (err) {
    console.error("[Dropbox Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
