/**
 * /api/webhooks/whatsapp — the app-level callback URL of Noviant's Meta app (App Dashboard →
 * WhatsApp → Configuration). Sources normally get their own URL (/api/webhooks/whatsapp/<id>); this
 * one receives deliveries for accounts subscribed without an override, routed by phone number id.
 *
 * GET: verification, with WHATSAPP_WEBHOOK_VERIFY_TOKEN.
 * POST: X-Hub-Signature-256 is checked against WHATSAPP_APP_SECRET, or against the app secret of a
 *       source whose phone number appears in the delivery; only verified sources receive messages.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { parseWhatsappWebhook } from "@/modules/sources/connectors/whatsapp-messages";
import { ingestWhatsappMessages, verifyWhatsappSignature, verifyWhatsappWebhookChallenge, whatsappAppSecretFor } from "@/modules/sources/connectors/whatsapp-webhooks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 1024 * 1024;

export async function GET(request: NextRequest) {
  const challenge = verifyWhatsappWebhookChallenge(request.nextUrl.searchParams, process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim() || null);
  if (!challenge) return new NextResponse("Forbidden", { status: 403 });
  return new NextResponse(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
}

export async function POST(request: NextRequest) {
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);
    const signature = request.headers.get("x-hub-signature-256");
    if (!signature) return errorResponse("Invalid signature", 401);

    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return errorResponse("Invalid JSON", 400);
    }
    // Candidates come from the (not yet trusted) body; nothing is stored unless a secret verifies.
    const byPhone = parseWhatsappWebhook(payload);
    const phoneIds = [...byPhone.keys()];
    const candidates = phoneIds.length
      ? await prisma.source.findMany({
          where: { type: "whatsapp", OR: phoneIds.map(id => ({ config: { path: ["phoneNumberId"], equals: id } })) },
          select: { id: true, workspaceId: true, config: true },
        })
      : [];
    const verified = candidates.filter(s => verifyWhatsappSignature(raw, signature, whatsappAppSecretFor(s.config)));
    if (verified.length === 0) {
      // Status updates and other events carry no messages: accept them only when Noviant's app signed them.
      if (verifyWhatsappSignature(raw, signature, process.env.WHATSAPP_APP_SECRET?.trim() || null)) return successResponse({ status: "ignored" });
      return errorResponse("Invalid signature", 401);
    }

    let stored = 0;
    let full = false;
    for (const source of verified) {
      const phoneNumberId = (source.config as { phoneNumberId?: string } | null)?.phoneNumberId ?? "";
      const messages = byPhone.get(phoneNumberId) ?? [];
      const result = await ingestWhatsappMessages(source, messages);
      if (result === "ok") stored += messages.length;
      if (result === "full") full = true;
    }
    if (full) return errorResponse("Inbox is full; retry later", 503);
    return successResponse({ status: "queued", sources: verified.length, messages: stored });
  } catch (error) {
    console.error("POST /api/webhooks/whatsapp error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
