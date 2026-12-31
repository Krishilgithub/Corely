/**
 * GET /api/sources/zendesk/connect — start of the Zendesk OAuth flow.
 *
 * Zendesk OAuth is per account (https://{subdomain}.zendesk.com/oauth/authorizations/new), so the
 * subdomain comes first: without `?subdomain=` this route shows a small form asking for it (with
 * one-click links for the accounts this person already connected). With a valid subdomain it creates
 * the OAuth state (bound to this user, workspace and subdomain) and continues to Zendesk.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, sourcesRedirect } from "@/lib/oauth-state";
import { normalizeZendeskSubdomain, zendeskOAuthApp, ZENDESK_SCOPES } from "@/modules/sources/connectors/zendesk-client";
import { connectPageResponse, requireConnectUser } from "@/modules/sources/connectors/whatsapp-connect-page";

export const dynamic = "force-dynamic";

const PROVIDER = "zendesk";

export async function GET(request: NextRequest) {
  try {
    const app = zendeskOAuthApp();
    if (!app) {
      console.error("[Zendesk Connect] ZENDESK_CLIENT_ID / ZENDESK_CLIENT_SECRET are not set");
      return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
    }

    const raw = request.nextUrl.searchParams.get("subdomain");
    const subdomain = normalizeZendeskSubdomain(raw);
    if (!subdomain) {
      const gate = await requireConnectUser(PROVIDER);
      if (!gate.ok) return gate.response;
      const mine = await prisma.source.findMany({
        where: { workspaceId: gate.user.workspaceId, userId: gate.user.id, type: PROVIDER },
        select: { config: true },
      });
      const known = [...new Set(mine.map(s => normalizeZendeskSubdomain((s.config as { zendeskSubdomain?: string } | null)?.zendeskSubdomain)).filter((s): s is string => !!s))];
      return connectPageResponse({
        title: "Connect Zendesk",
        intro:
          "Noviant indexes your tickets (public replies, and internal notes visible only to Zendesk agents) and Help Center articles. Sign in as a Zendesk admin so Noviant can also set up live updates.",
        notices: raw ? [{ tone: "error", text: "That isn't a Zendesk subdomain. Enter the part before .zendesk.com, e.g. acme." }] : [],
        sections: [
          ...(known.length
            ? [{ kind: "links" as const, heading: "Reconnect", links: known.map(s => ({ href: `/api/sources/zendesk/connect?subdomain=${encodeURIComponent(s)}`, label: `${s}.zendesk.com` })) }]
            : []),
          {
            kind: "form" as const,
            heading: known.length ? "Another Zendesk account" : undefined,
            action: "/api/sources/zendesk/connect",
            method: "GET" as const,
            fields: [
              {
                name: "subdomain",
                label: "Zendesk subdomain",
                placeholder: "acme",
                help: "Your Zendesk address is https://<subdomain>.zendesk.com.",
                required: true,
                value: raw ?? "",
              },
            ],
            submit: "Continue to Zendesk",
          },
        ],
      });
    }

    const begun = await beginOAuthConnect(PROVIDER, { data: { subdomain } });
    if (!begun.ok) return begun.response;

    const authUrl = new URL(`https://${subdomain}.zendesk.com/oauth/authorizations/new`);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", app.clientId);
    authUrl.searchParams.set("redirect_uri", appUrl("/api/sources/zendesk/callback"));
    authUrl.searchParams.set("scope", ZENDESK_SCOPES.join(" "));
    authUrl.searchParams.set("state", begun.state);

    // Usually reached by submitting the form above, so continue with a page rather than a redirect
    // (the site CSP's form-action applies to redirects that follow a form submission).
    return connectPageResponse({ title: "Opening Zendesk…", continueTo: { href: authUrl.toString(), label: `Continue to ${subdomain}.zendesk.com` } });
  } catch (err) {
    console.error("[Zendesk Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}
