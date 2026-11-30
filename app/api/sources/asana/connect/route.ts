/**
 * GET /api/sources/asana/connect — start the Asana OAuth flow (needs sources:write).
 * Redirect URI: ${appUrl()}/api/sources/asana/callback (register it in the Asana developer console).
 */
import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";
import { asanaOAuthScopes } from "@/modules/sources/connectors/asana";
import { ASANA_OAUTH, isOAuthConfigured } from "@/modules/sources/connectors/asana-dropbox-box-oauth";

export const dynamic = "force-dynamic";

const PROVIDER = "asana";

export async function GET() {
  try {
    if (!isOAuthConfigured(ASANA_OAUTH)) {
      console.error("[Asana Connect] ASANA_CLIENT_ID or ASANA_CLIENT_SECRET is not set");
      return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
    }
    const begun = await beginOAuthConnect(PROVIDER);
    if (!begun.ok) return begun.response;

    const authUrl = new URL("https://app.asana.com/-/oauth_authorize");
    authUrl.searchParams.set("client_id", process.env.ASANA_CLIENT_ID!.trim());
    authUrl.searchParams.set("redirect_uri", appUrl("/api/sources/asana/callback"));
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("state", begun.state);
    authUrl.searchParams.set("scope", asanaOAuthScopes());
    return NextResponse.redirect(authUrl.toString());
  } catch (err) {
    console.error("[Asana Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
