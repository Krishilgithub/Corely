import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";

export const dynamic = "force-dynamic";

const PROVIDER = "notion";

export async function GET() {
  try {
    const clientId = process.env.NOTION_CLIENT_ID;
    if (!clientId) {
      console.error("[Notion Connect] NOTION_CLIENT_ID is not set");
      return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
    }

    const begun = await beginOAuthConnect(PROVIDER);
    if (!begun.ok) return begun.response;

    const authUrl = new URL("https://api.notion.com/v1/oauth/authorize");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("owner", "user");
    authUrl.searchParams.set("redirect_uri", appUrl("/api/sources/notion/callback"));
    authUrl.searchParams.set("state", begun.state);

    return NextResponse.redirect(authUrl.toString());
  } catch (err) {
    console.error("[Notion Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
