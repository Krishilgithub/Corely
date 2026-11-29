import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";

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
    authUrl.searchParams.set("scope", "read");
    authUrl.searchParams.set("state", begun.state);
    authUrl.searchParams.set("prompt", "consent");

    return NextResponse.redirect(authUrl.toString());
  } catch (err) {
    console.error("[Linear Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
