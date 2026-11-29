import { NextResponse } from "next/server";
import { google } from "googleapis";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";

export const dynamic = "force-dynamic";

const PROVIDER = "gmail";

const SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
];

export async function GET() {
  try {
    const clientId = process.env.GMAIL_CLIENT_ID ?? process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GMAIL_CLIENT_SECRET ?? process.env.GOOGLE_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      console.error("[Gmail Connect] GMAIL_CLIENT_ID/GMAIL_CLIENT_SECRET (or GOOGLE_*) are not set");
      return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
    }

    const begun = await beginOAuthConnect(PROVIDER);
    if (!begun.ok) return begun.response;

    const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, appUrl("/api/sources/gmail/callback"));
    const authUrl = oauth2Client.generateAuthUrl({
      access_type: "offline",
      prompt: "consent",
      scope: SCOPES,
      state: begun.state,
    });

    return NextResponse.redirect(authUrl);
  } catch (err) {
    console.error("[Gmail Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
