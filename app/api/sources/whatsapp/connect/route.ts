/**
 * /api/sources/whatsapp/connect — connect a WhatsApp Business (Cloud API) number.
 *
 * GET              → a page explaining what Noviant can index (messages from now on: the Cloud API has
 *                    no history) with two ways in: Meta Embedded Signup (when Noviant's Meta app is
 *                    configured) and a manual form for a System User token.
 * GET ?mode=embedded → starts Embedded Signup (Facebook Login for Business with the WhatsApp
 *                    configuration); app/api/sources/whatsapp/callback finishes it.
 * POST             → the manual form: phone number ID, WhatsApp Business Account ID, System User
 *                    token and app secret. The form carries a single-use OAuth state (bound to this
 *                    user and workspace) as its CSRF token; the details are checked against the Graph
 *                    API before anything is stored, and the token and secret are stored encrypted.
 */
import { NextRequest, NextResponse } from "next/server";
import { logAudit } from "@/lib/audit";
import { appUrl } from "@/lib/app-url";
import { beginOAuthConnect, consumeOAuthState, sourcesRedirect } from "@/lib/oauth-state";
import { LimitExceededError } from "@/lib/billing/limits";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { graphVersion, whatsappMetaApp, WhatsappAuthError } from "@/modules/sources/connectors/whatsapp-api";
import { connectWhatsappNumber, WhatsappConnectError } from "@/modules/sources/connectors/whatsapp";
import { connectPageResponse, requireConnectUser, type ConnectSection } from "@/modules/sources/connectors/whatsapp-connect-page";

export const dynamic = "force-dynamic";

const PROVIDER = "whatsapp";
const NO_HISTORY =
  "WhatsApp's Cloud API has no message history: Noviant indexes messages from the moment you connect, as they arrive, plus the template messages Noviant sends. Chats are visible only to you until you share the source.";

function embeddedConfigured(): boolean {
  const app = whatsappMetaApp();
  return Boolean(app.appId && app.appSecret && app.configId);
}

async function formPage(opts: { error?: string; values?: { phoneNumberId?: string; wabaId?: string }; status?: number } = {}) {
  const begun = await beginOAuthConnect(PROVIDER, { data: { mode: "manual" } });
  if (!begun.ok) return begun.response;
  const sections: ConnectSection[] = [];
  if (embeddedConfigured()) {
    sections.push({
      kind: "links",
      heading: "Connect with Meta",
      description: "Sign in with Facebook, pick (or create) your WhatsApp Business Account and number. Noviant receives a token for that account only.",
      links: [{ href: "/api/sources/whatsapp/connect?mode=embedded", label: "Continue with Meta", primary: true }],
    });
  }
  sections.push({
    kind: "form",
    heading: embeddedConfigured() ? "Or connect manually" : "Connect your number",
    description:
      "Use a System User access token from Meta Business Settings (with whatsapp_business_messaging and whatsapp_business_management). Both IDs are in WhatsApp Manager → API Setup.",
    action: "/api/sources/whatsapp/connect",
    method: "POST",
    hidden: { state: begun.state },
    fields: [
      { name: "phoneNumberId", label: "Phone number ID", inputMode: "numeric", pattern: "\\d{5,30}", required: true, value: opts.values?.phoneNumberId, placeholder: "106540352242922" },
      { name: "wabaId", label: "WhatsApp Business Account ID", inputMode: "numeric", pattern: "\\d{5,30}", required: true, value: opts.values?.wabaId, placeholder: "102290129340398" },
      { name: "accessToken", label: "System User access token", type: "password", required: true, help: "Stored encrypted. A permanent (never-expiring) token avoids reconnecting." },
      { name: "appSecret", label: "App secret", type: "password", required: true, help: "Meta app → App settings → Basic. Used to check that webhook deliveries really come from Meta." },
    ],
    submit: "Connect number",
  });
  return connectPageResponse({
    title: "Connect WhatsApp Business",
    intro: NO_HISTORY,
    notices: opts.error ? [{ tone: "error", text: opts.error }] : [],
    sections,
    status: opts.status,
  });
}

export async function GET(request: NextRequest) {
  try {
    if (request.nextUrl.searchParams.get("mode") !== "embedded") return await formPage();

    const app = whatsappMetaApp();
    if (!app.appId || !app.appSecret || !app.configId) {
      console.error("[WhatsApp Connect] Embedded Signup needs WHATSAPP_APP_ID, WHATSAPP_APP_SECRET and WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID");
      return sourcesRedirect({ error: "not_configured", provider: PROVIDER });
    }
    const begun = await beginOAuthConnect(PROVIDER, { data: { mode: "embedded" } });
    if (!begun.ok) return begun.response;
    const url = new URL(`https://www.facebook.com/${graphVersion()}/dialog/oauth`);
    url.searchParams.set("client_id", app.appId);
    url.searchParams.set("redirect_uri", appUrl("/api/sources/whatsapp/callback"));
    url.searchParams.set("state", begun.state);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("config_id", app.configId);
    url.searchParams.set("override_default_response_type", "true");
    url.searchParams.set("extras", JSON.stringify({ setup: {}, featureType: "", sessionInfoVersion: "3" }));
    return NextResponse.redirect(url.toString());
  } catch (err) {
    console.error("[WhatsApp Connect Error]", (err as Error)?.message);
    return sourcesRedirect({ error: "connect_failed", provider: PROVIDER });
  }
}

const field = (form: FormData, name: string, max: number) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim().slice(0, max) : "";
};

export async function POST(request: NextRequest) {
  const gate = await requireConnectUser(PROVIDER);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return formPage({ error: "The form couldn't be read. Try again.", status: 400 });
  }
  const phoneNumberId = field(form, "phoneNumberId", 40).replace(/\s/g, "");
  const wabaId = field(form, "wabaId", 40).replace(/\s/g, "");
  const values = { phoneNumberId, wabaId };

  // CSRF: the single-use state issued with this form, for this same user and workspace.
  const state = await consumeOAuthState(field(form, "state", 256), PROVIDER);
  if (!state || state.userId !== user.id || state.workspaceId !== user.workspaceId || (state.data as { mode?: string } | null)?.mode !== "manual") {
    return formPage({ error: "This form expired. Enter the details again.", values, status: 400 });
  }

  const accessToken = field(form, "accessToken", 2048);
  const appSecret = field(form, "appSecret", 256);
  if (!/^\d{5,30}$/.test(phoneNumberId) || !/^\d{5,30}$/.test(wabaId)) return formPage({ error: "Both IDs are numbers; copy them from WhatsApp Manager → API Setup.", values, status: 400 });
  if (!/^[A-Za-z0-9_\-|.]{20,2048}$/.test(accessToken)) return formPage({ error: "That doesn't look like a Meta access token.", values, status: 400 });
  if (!/^[A-Za-z0-9]{16,128}$/.test(appSecret)) return formPage({ error: "That doesn't look like a Meta app secret (App settings → Basic).", values, status: 400 });

  try {
    const result = await connectWhatsappNumber({
      workspaceId: user.workspaceId,
      userId: user.id,
      token: accessToken,
      phoneNumberId,
      wabaId,
      appSecret,
      connection: "manual",
    });
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: result.created ? "source.connect" : "source.reconnect",
      targetType: "source",
      targetId: result.source.id,
      details: `${result.created ? "Connected" : "Reconnected"} WhatsApp Business number ${result.phone.display_phone_number ?? phoneNumberId}`,
      metadata: { provider: PROVIDER, connection: "manual", webhook: result.webhook.status },
      request,
    });
    await enqueueSourceSync(result.source, "connect");

    const live = result.webhook.status === "subscribed";
    return connectPageResponse({
      title: "WhatsApp Business connected",
      intro: NO_HISTORY,
      notices: [
        live
          ? { tone: "success", text: "Live: Meta will send new messages to Noviant as they arrive." }
          : { tone: "info", text: "One more step: point your Meta app's webhook at Noviant so new messages reach it." },
      ],
      sections: [
        {
          kind: "details",
          heading: "Number",
          rows: [
            { label: "Phone number", value: result.phone.display_phone_number ?? phoneNumberId },
            { label: "Business name", value: result.phone.verified_name ?? "—" },
          ],
        },
        ...(live
          ? []
          : [
              {
                kind: "details" as const,
                heading: "Webhook setup",
                description: `Noviant couldn't register its callback automatically${result.webhook.error ? ` (${result.webhook.error})` : ""}. Copy the verify token now: it is shown only here (connect again to see a new one).`,
                rows: [
                  { label: "Callback URL", value: result.webhook.callbackUrl, code: true },
                  { label: "Verify token", value: result.webhook.verifyToken, code: true },
                ],
                steps: [
                  "Open your app in Meta for Developers → WhatsApp → Configuration.",
                  "Under Webhook, choose Edit, paste the callback URL and verify token, then Verify and save.",
                  "In Webhook fields, subscribe to “messages” (and “smb_message_echoes” if you also use the WhatsApp Business app).",
                ],
              },
            ]),
        { kind: "links", links: [{ href: "/dashboard/sources?connected=whatsapp", label: "Go to Sources", primary: true }] },
      ],
    });
  } catch (err) {
    if (err instanceof LimitExceededError) return sourcesRedirect({ error: "plan_limit", provider: PROVIDER });
    if (err instanceof WhatsappConnectError) return formPage({ error: err.message, values, status: 400 });
    if (err instanceof WhatsappAuthError) return formPage({ error: "Meta rejected the access token (expired, revoked or missing permissions).", values, status: 400 });
    console.error("[WhatsApp Connect] Manual connect failed:", err instanceof Error ? err.message : err);
    return formPage({ error: "Couldn't connect right now. Try again in a moment.", values, status: 502 });
  }
}
