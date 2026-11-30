import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";
import { SLACK_BOT_SCOPES } from "@/modules/sources/connectors/slack-api";

export const dynamic = "force-dynamic";

const PROVIDER = "slack";

export async function GET() {
  try {
    const clientId = process.env.SLACK_CLIENT_ID;
    if (!clientId) {
      console.error("[Slack Connect] SLACK_CLIENT_ID is not set");
      return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
    }

    const begun = await beginOAuthConnect(PROVIDER);
    if (!begun.ok) return begun.response;

    const authUrl = new URL("https://slack.com/oauth/v2/authorize");
    authUrl.searchParams.set("client_id", clientId);
    // One list for ingestion, workflow posting and the bot (slack-api.ts). Sources connected before a
    // scope was added keep their old grant until they reconnect.
    authUrl.searchParams.set("scope", SLACK_BOT_SCOPES.join(","));
    authUrl.searchParams.set("redirect_uri", appUrl("/api/sources/slack/callback"));
    authUrl.searchParams.set("state", begun.state);

    return NextResponse.redirect(authUrl.toString());
  } catch (err) {
    console.error("[Slack Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
