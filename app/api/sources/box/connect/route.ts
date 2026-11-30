/**
 * GET /api/sources/box/connect — start the Box OAuth 2.0 flow (needs sources:write).
 * Scopes come from the Box app's configuration (Read all files and folders + Manage webhooks).
 * Redirect URI: ${appUrl()}/api/sources/box/callback (register it in the Box Developer Console).
 */
import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";
import { BOX_OAUTH, isOAuthConfigured } from "@/modules/sources/connectors/asana-dropbox-box-oauth";

export const dynamic = "force-dynamic";

const PROVIDER = "box";

export async function GET() {
  try {
    if (!isOAuthConfigured(BOX_OAUTH)) {
      console.error("[Box Connect] BOX_CLIENT_ID or BOX_CLIENT_SECRET is not set");
      return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
    }
    const begun = await beginOAuthConnect(PROVIDER);
    if (!begun.ok) return begun.response;

    const authUrl = new URL("https://account.box.com/api/oauth2/authorize");
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", process.env.BOX_CLIENT_ID!.trim());
    authUrl.searchParams.set("redirect_uri", appUrl("/api/sources/box/callback"));
    authUrl.searchParams.set("state", begun.state);
    return NextResponse.redirect(authUrl.toString());
  } catch (err) {
    console.error("[Box Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
