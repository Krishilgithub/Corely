/**
 * POST /api/webhooks/box?source=<sourceId> — Box webhook v2 deliveries
 * (modules/sources/connectors/box-webhooks.ts).
 *
 * Checks box-signature-primary / box-signature-secondary (base64 HMAC-SHA256 of body + delivery
 * timestamp with BOX_WEBHOOK_PRIMARY_KEY / BOX_WEBHOOK_SECONDARY_KEY, constant time, timestamp within
 * 10 minutes), then that the webhook id is one this source created. Trashed/deleted items are removed at
 * once; other changes queue a hinted, debounced `source.sync`.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { deleteDocuments } from "@/modules/sources/pipeline";
import { enqueueHintedSync } from "@/modules/sources/connectors/github-linear-sync-hints";
import { boxDocId } from "@/modules/sources/connectors/box";
import {
  boxWebhookKeys,
  mergeBoxHints,
  planBoxWebhook,
  readBoxHooks,
  verifyBoxSignature,
  type BoxWebhookPayload,
} from "@/modules/sources/connectors/box-webhooks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);
    const keys = boxWebhookKeys();
    if (!keys.primary && !keys.secondary) return errorResponse("Box webhooks are not configured", 503);
    const signed = verifyBoxSignature({
      rawBody: raw,
      timestamp: request.headers.get("box-delivery-timestamp"),
      primary: request.headers.get("box-signature-primary"),
      secondary: request.headers.get("box-signature-secondary"),
      keys,
    });
    if (!signed) return errorResponse("Invalid signature", 401);

    let payload: BoxWebhookPayload;
    try {
      payload = JSON.parse(raw) as BoxWebhookPayload;
    } catch {
      return errorResponse("Invalid JSON", 400);
    }
    const sourceId = request.nextUrl.searchParams.get("source") ?? "";
    if (!UUID.test(sourceId)) return errorResponse("Unknown webhook", 404);
    const source = await prisma.source.findUnique({ where: { id: sourceId }, select: { id: true, workspaceId: true, type: true, config: true } });
    // Box signs with app-wide keys, so also require that this source created the webhook.
    const ours = source?.type === "box" && Object.values(readBoxHooks(source.config)).some(h => h.webhookId && h.webhookId === payload.webhook?.id);
    if (!source || !ours) return errorResponse("Unknown webhook", 404);

    const plan = planBoxWebhook(payload);
    let deleted = 0;
    if (plan.trashedFileIds.length) deleted += await deleteDocuments({ sourceId: source.id, externalIds: plan.trashedFileIds.map(boxDocId) });
    for (const folderId of plan.trashedFolderIds) {
      const under = await prisma.document.findMany({
        where: { sourceId: source.id, metadata: { path: ["folderIds"], array_contains: [folderId] } },
        select: { externalId: true },
      });
      if (under.length) deleted += await deleteDocuments({ sourceId: source.id, externalIds: under.map(d => d.externalId) });
    }
    let queued = false;
    if (plan.hint) {
      const job = await enqueueHintedSync(source, plan.hint, mergeBoxHints);
      queued = !job.deduped || job.merged;
    }
    return successResponse({ status: "ok", deleted, queued });
  } catch (error) {
    console.error("POST /api/webhooks/box error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
