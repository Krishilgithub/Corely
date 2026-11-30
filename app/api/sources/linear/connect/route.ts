import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";
import { LINEAR_WRITE_SCOPES } from "@/lib/actions/providers/linear";

export const dynamic = "force-dynamic";

const PROVIDER = "linear";

export async function GET() {
  try {
    const clientId = process.env.LINEAR_CLIENT_ID;
    if (!clientId) {
      console.error("[Linear Connect] LINEAR_CLIENT_ID is not set");
      return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
    }

    const begun = await beginOAuthConnect(PROVIDER);
    if (!begun.ok) return begun.response;

    const authUrl = new URL("https://linear.app/oauth/authorize");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", appUrl("/api/sources/linear/callback"));
    authUrl.searchParams.set("response_type", "code");
    // "read" for the connector, plus issues:create and comments:create so approved actions can file
    // issues and comments as this person (AI-03). Linear expects a comma-separated list.
    authUrl.searchParams.set("scope", ["read", ...LINEAR_WRITE_SCOPES].join(","));
    authUrl.searchParams.set("state", begun.state);
    authUrl.searchParams.set("prompt", "consent");

    return NextResponse.redirect(authUrl.toString());
  } catch (err) {
    console.error("[Linear Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
