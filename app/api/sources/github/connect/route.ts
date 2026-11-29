import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";

export const dynamic = "force-dynamic";

const PROVIDER = "github";

export async function GET() {
  try {
    const clientId = process.env.GITHUB_CLIENT_ID;
    if (!clientId) {
      console.error("[GitHub Connect] GITHUB_CLIENT_ID is not set");
      return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
    }

    const begun = await beginOAuthConnect(PROVIDER);
    if (!begun.ok) return begun.response;

    const authUrl = new URL("https://github.com/login/oauth/authorize");
    authUrl.searchParams.set("client_id", clientId);
    // Request scopes to read user profile and repository content
    authUrl.searchParams.set("scope", "read:user repo read:org");
    authUrl.searchParams.set("redirect_uri", appUrl("/api/sources/github/callback"));
    authUrl.searchParams.set("state", begun.state);
    authUrl.searchParams.set("prompt", "consent");

    return NextResponse.redirect(authUrl.toString());
  } catch (err) {
    console.error("[GitHub Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
