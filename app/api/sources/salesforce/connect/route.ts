/**
 * GET /api/sources/salesforce/connect[?environment=sandbox] — start the Salesforce OAuth web server
 * flow with PKCE (CON-19).
 *
 * The PKCE verifier is created here and kept, encrypted, in the single-use OAuth state row (with the
 * login host), so the callback can prove it started this flow. Scopes: `api` (read records and run the
 * approved write actions) and `refresh_token` (offline access). The login host is production, the
 * sandbox host (`?environment=sandbox`), or SALESFORCE_LOGIN_URL (e.g. an org's My Domain).
 */
import { NextRequest, NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { encrypt } from "@/lib/crypto";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";
import { newPkceVerifier, pkceChallenge, salesforceLoginUrl, SALESFORCE_SCOPES } from "@/modules/sources/connectors/salesforce-client";

export const dynamic = "force-dynamic";

const PROVIDER = "salesforce";

export async function GET(request: NextRequest) {
  try {
    const clientId = process.env.SALESFORCE_CLIENT_ID;
    if (!clientId || !process.env.SALESFORCE_CLIENT_SECRET) {
      console.error("[Salesforce Connect] SALESFORCE_CLIENT_ID or SALESFORCE_CLIENT_SECRET is not set");
      return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
    }

    const loginUrl = salesforceLoginUrl(request.nextUrl.searchParams.get("environment"));
    const verifier = newPkceVerifier();
    const begun = await beginOAuthConnect(PROVIDER, { data: { pkce: encrypt(verifier), loginUrl } });
    if (!begun.ok) return begun.response;

    const authUrl = new URL(`${loginUrl}/services/oauth2/authorize`);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", appUrl("/api/sources/salesforce/callback"));
    authUrl.searchParams.set("scope", SALESFORCE_SCOPES.join(" "));
    authUrl.searchParams.set("state", begun.state);
    authUrl.searchParams.set("code_challenge", pkceChallenge(verifier));
    authUrl.searchParams.set("code_challenge_method", "S256");

    return NextResponse.redirect(authUrl.toString());
  } catch (err) {
    console.error("[Salesforce Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
