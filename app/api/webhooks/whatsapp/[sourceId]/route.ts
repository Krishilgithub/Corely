/**
 * /api/webhooks/whatsapp/<sourceId> — the callback URL Noviant registers for ONE WhatsApp source
 * (`override_callback_uri` on the WhatsApp Business Account, or set by hand in the customer's Meta app).
 *
 * GET: Meta's verification request; answered with hub.challenge only when hub.verify_token equals
 *      this source's own verify token.
 * POST: deliveries, verified with X-Hub-Signature-256 against the source's app secret (or Noviant's,
 *      WHATSAPP_APP_SECRET, for Embedded Signup). Only messages for this source's phone number are
 *      kept; they go to the source's inbox and a debounced sync indexes them.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { parseWhatsappWebhook } from "@/modules/sources/connectors/whatsapp-messages";
import {
  ingestWhatsappMessages,
  verifyWhatsappSignature,
  verifyWhatsappWebhookChallenge,
  whatsappAppSecretFor,
  whatsappConfig,
  whatsappVerifyTokenFor,
} from "@/modules/sources/connectors/whatsapp-webhooks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function loadSource(sourceId: string) {
  if (!UUID_RE.test(sourceId)) return null;
  return prisma.source.findFirst({ where: { id: sourceId, type: "whatsapp" }, select: { id: true, workspaceId: true, config: true } });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ sourceId: string }> }) {
  const { sourceId } = await params;
  const source = await loadSource(sourceId);
  const challenge = verifyWhatsappWebhookChallenge(request.nextUrl.searchParams, source ? whatsappVerifyTokenFor(source.config) : null);
  if (!challenge) return new NextResponse("Forbidden", { status: 403 });
  return new NextResponse(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ sourceId: string }> }) {
  try {
    const { sourceId } = await params;
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);
    const source = await loadSource(sourceId);
    if (!source) return errorResponse("Invalid signature", 401);
    const secret = whatsappAppSecretFor(source.config);
    if (!secret) return errorResponse("WhatsApp webhooks are not configured", 503);
    if (!verifyWhatsappSignature(raw, request.headers.get("x-hub-signature-256"), secret)) return errorResponse("Invalid signature", 401);

    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return errorResponse("Invalid JSON", 400);
    }
    const messages = parseWhatsappWebhook(payload).get(whatsappConfig(source.config).phoneNumberId ?? "") ?? [];
    if (messages.length === 0) return successResponse({ status: "ignored" });
    const result = await ingestWhatsappMessages(source, messages);
    // Meta retries non-2xx deliveries for days: a full inbox (syncs failing) waits rather than drops.
    if (result === "full") return errorResponse("Inbox is full; retry later", 503);
    return successResponse({ status: result === "ok" ? "queued" : "ignored", messages: messages.length });
  } catch (error) {
    console.error("POST /api/webhooks/whatsapp/[sourceId] error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
