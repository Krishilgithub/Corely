import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";
import { SLACK_BOT_SCOPES } from "@/modules/sources/connectors/slack-api";
import { SLACK_WRITE_SCOPES } from "@/lib/actions/providers/slack";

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
    // Read scopes for the connector, plus chat:write so approved workflow steps and Ask Corely
    // proposals can post messages (AI-03). Sources connected before this must reconnect to post.
    authUrl.searchParams.set("scope", [...new Set([...SLACK_BOT_SCOPES, ...SLACK_WRITE_SCOPES])].join(","));
    authUrl.searchParams.set("redirect_uri", appUrl("/api/sources/slack/callback"));
    authUrl.searchParams.set("state", begun.state);

    return NextResponse.redirect(authUrl.toString());
  } catch (err) {
    console.error("[Slack Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
