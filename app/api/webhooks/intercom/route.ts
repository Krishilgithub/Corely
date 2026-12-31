/**
 * POST /api/webhooks/intercom — Intercom webhook deliveries for every workspace that installed the
 * Noviant app (topics are picked on the app in the Developer Hub).
 *
 * Verified with `X-Hub-Signature` (sha1 HMAC of the raw body with INTERCOM_CLIENT_SECRET) before
 * anything else; the body's app_id selects the Noviant sources for that Intercom workspace.
 * `conversation.deleted` removes the documents at once; other conversation topics queue a hinted,
 * debounced sync. Intercom's "ping" (sent when the URL is saved) and unknown topics are acknowledged.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { deleteDocuments } from "@/modules/sources/pipeline";
import { enqueueHintedSync } from "@/modules/sources/connectors/github-linear-sync-hints";
import { intercomConversationId, intercomNotesId } from "@/modules/sources/connectors/intercom";
import { mergeIntercomHints, planIntercomEvent, verifyIntercomSignature, type IntercomWebhookPayload } from "@/modules/sources/connectors/intercom-webhooks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 1024 * 1024;

export async function POST(request: NextRequest) {
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);
    const secret = process.env.INTERCOM_CLIENT_SECRET?.trim();
    if (!secret) return errorResponse("Intercom webhooks are not configured", 503);
    if (!verifyIntercomSignature(raw, request.headers.get("x-hub-signature"), secret)) return errorResponse("Invalid signature", 401);

    let payload: IntercomWebhookPayload;
    try {
      payload = JSON.parse(raw) as IntercomWebhookPayload;
    } catch {
      return errorResponse("Invalid JSON", 400);
    }
    const plan = planIntercomEvent(payload);
    const appId = typeof payload.app_id === "string" ? payload.app_id : null;
    if (!plan || !appId) return successResponse({ status: "ignored", topic: payload.topic ?? null });

    const sources = await prisma.source.findMany({
      where: { type: "intercom", config: { path: ["intercomAppId"], equals: appId } },
      select: { id: true, workspaceId: true },
    });
    let deleted = 0;
    let queued = 0;
    for (const source of sources) {
      const ids = plan.deleteConversationIds.flatMap(id => [intercomConversationId(id), intercomNotesId(id)]);
      if (ids.length) deleted += await deleteDocuments({ sourceId: source.id, externalIds: ids });
      if (plan.hint) {
        const job = await enqueueHintedSync(source, plan.hint, mergeIntercomHints);
        if (!job.deduped || job.merged) queued++;
      }
    }
    return successResponse({ status: "ok", sources: sources.length, deleted, queued });
  } catch (error) {
    console.error("POST /api/webhooks/intercom error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
