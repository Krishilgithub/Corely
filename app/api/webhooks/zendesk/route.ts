/**
 * POST /api/webhooks/zendesk?source=<sourceId> — deliveries from the webhooks Noviant creates in a
 * Zendesk account (see modules/sources/connectors/zendesk-webhooks.ts).
 *
 * The query string only names which source's signing secrets to try; nothing happens unless
 * `X-Zendesk-Webhook-Signature` verifies (HMAC-SHA256 over timestamp + raw body, base64) with one of
 * them and the timestamp is recent. A ticket or article change queues a hinted, debounced sync.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { enqueueHintedSync } from "@/modules/sources/connectors/github-linear-sync-hints";
import { mergeZendeskHints, planZendeskEvent, verifyZendeskSignature, zendeskWebhookSecrets } from "@/modules/sources/connectors/zendesk-webhooks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 512 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);
    const signature = request.headers.get("x-zendesk-webhook-signature");
    const timestamp = request.headers.get("x-zendesk-webhook-signature-timestamp");
    const sourceId = request.nextUrl.searchParams.get("source") ?? "";
    if (!signature || !timestamp || !UUID_RE.test(sourceId)) return errorResponse("Invalid signature", 401);

    const source = await prisma.source.findFirst({
      where: { id: sourceId, type: "zendesk" },
      select: { id: true, workspaceId: true, config: true },
    });
    const secrets = source ? zendeskWebhookSecrets(source.config) : [];
    if (!source || !secrets.some(secret => verifyZendeskSignature(raw, signature, timestamp, secret))) {
      return errorResponse("Invalid signature", 401);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return errorResponse("Invalid JSON", 400);
    }
    const hint = planZendeskEvent(payload);
    if (!hint) return successResponse({ status: "ignored" });
    const job = await enqueueHintedSync(source, hint, mergeZendeskHints);
    return successResponse({ status: "queued", merged: job.merged });
  } catch (error) {
    console.error("POST /api/webhooks/zendesk error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
