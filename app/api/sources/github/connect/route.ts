import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";
import { githubScopes } from "@/modules/sources/connectors/github-client";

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
    // repo: private repos, issues, PRs, collaborators (ACLs) · read:org: org repos and teams ·
    // read:user + user:email: who connected (ExternalIdentity). admin:repo_hook only when the
    // owner opted in to automatic repository webhooks (GITHUB_AUTO_WEBHOOKS=true).
    authUrl.searchParams.set("scope", githubScopes().join(" "));
    authUrl.searchParams.set("redirect_uri", appUrl("/api/sources/github/callback"));
    authUrl.searchParams.set("state", begun.state);
    authUrl.searchParams.set("allow_signup", "false");

    return NextResponse.redirect(authUrl.toString());
  } catch (err) {
    console.error("[GitHub Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
