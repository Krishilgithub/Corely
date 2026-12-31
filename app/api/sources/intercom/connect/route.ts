/**
 * GET /api/sources/intercom/connect — start of the Intercom OAuth flow.
 * What Noviant may read and write is set on the Noviant app in the Intercom Developer Hub (Intercom has
 * no scope parameter); see learning/43-support-messaging.md for the permissions to tick.
 */
import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";
import { intercomOAuthApp } from "@/modules/sources/connectors/intercom-client";

export const dynamic = "force-dynamic";

const PROVIDER = "intercom";

export async function GET() {
  try {
    const app = intercomOAuthApp();
    if (!app) {
      console.error("[Intercom Connect] INTERCOM_CLIENT_ID / INTERCOM_CLIENT_SECRET are not set");
      return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
    }
    const begun = await beginOAuthConnect(PROVIDER);
    if (!begun.ok) return begun.response;

    const authUrl = new URL("https://app.intercom.com/oauth");
    authUrl.searchParams.set("client_id", app.clientId);
    authUrl.searchParams.set("redirect_uri", appUrl("/api/sources/intercom/callback"));
    authUrl.searchParams.set("state", begun.state);
    return NextResponse.redirect(authUrl.toString());
  } catch (err) {
    console.error("[Intercom Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
