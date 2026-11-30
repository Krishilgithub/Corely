/**
 * GET /api/sources/hubspot/connect — start the HubSpot OAuth flow (CON-19).
 *
 * Required scopes: the CRM read scopes the connector needs plus the write scopes approved actions use
 * (notes, tasks, deal stages). Optional scopes (tickets, one-to-one email bodies) let portals without
 * Service Hub still install; the connector skips what was not granted.
 */
import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";
import { HUBSPOT_AUTHORIZE_URL, HUBSPOT_OPTIONAL_SCOPES, HUBSPOT_READ_SCOPES } from "@/modules/sources/connectors/hubspot-client";
import { HUBSPOT_WRITE_SCOPES } from "@/lib/actions/providers/hubspot";

export const dynamic = "force-dynamic";

const PROVIDER = "hubspot";

export async function GET() {
  try {
    const clientId = process.env.HUBSPOT_CLIENT_ID;
    if (!clientId || !process.env.HUBSPOT_CLIENT_SECRET) {
      console.error("[HubSpot Connect] HUBSPOT_CLIENT_ID or HUBSPOT_CLIENT_SECRET is not set");
      return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
    }

    const begun = await beginOAuthConnect(PROVIDER);
    if (!begun.ok) return begun.response;

    const authUrl = new URL(HUBSPOT_AUTHORIZE_URL);
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", appUrl("/api/sources/hubspot/callback"));
    authUrl.searchParams.set("scope", [...HUBSPOT_READ_SCOPES, ...HUBSPOT_WRITE_SCOPES].join(" "));
    authUrl.searchParams.set("optional_scope", HUBSPOT_OPTIONAL_SCOPES.join(" "));
    authUrl.searchParams.set("state", begun.state);

    return NextResponse.redirect(authUrl.toString());
  } catch (err) {
    console.error("[HubSpot Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
