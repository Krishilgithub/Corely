/**
 * POST /api/webhooks/notion — Notion integration webhooks (CON-05, infrastructure half).
 *
 * Setup (owner): in the Notion integration settings add the subscription URL
 * appUrl("/api/webhooks/notion"). Notion then POSTs `{ "verification_token": "secret_…" }` once.
 * Capture it by setting NOTION_WEBHOOK_LOG_VERIFICATION=1 for that moment (it is printed once to the
 * server log), paste it into Notion's Verify form, store it as NOTION_WEBHOOK_VERIFICATION_TOKEN and
 * unset the logging flag. Every event after that is signed:
 * `X-Notion-Signature: sha256=HMAC_SHA256(verification_token, raw body)`.
 *
 * Events carry the Notion `workspace_id`. For every Noviant source connected to that Notion workspace
 * (Source.config.notionWorkspaceId) the event is mapped to targeted work (notion-webhooks.ts: re-read
 * a page or a data source's recent rows, delete a page and what is below it), stored in
 * Source.syncCursor.pending, and a deduped, slightly delayed `source.sync` (trigger "webhook") is
 * queued; a deleted page's document is removed at once. Events with nothing to index are ignored.
 * https://developers.notion.com/reference/webhooks
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { verifyNotionSignature } from "@/lib/webhooks/verify";
import { queueHintedSync } from "@/lib/jobs/register/slack-notion";
import { deleteDocuments } from "@/modules/sources/pipeline";
import { notionEventToPending, type NotionWebhookEvent } from "@/modules/sources/connectors/notion-webhooks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const DEBOUNCE_MS = 30_000;
const MAX_BODY_BYTES = 256 * 1024;

interface NotionEvent extends NotionWebhookEvent {
  verification_token?: string;
}

export async function POST(request: NextRequest) {
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);

    let body: NotionEvent;
    try {
      body = JSON.parse(raw) as NotionEvent;
    } catch {
      return errorResponse("Invalid JSON", 400);
    }

    const secret = process.env.NOTION_WEBHOOK_VERIFICATION_TOKEN?.trim();
    const signature = request.headers.get("x-notion-signature");

    // One-time subscription verification request (unsigned by design).
    if (typeof body.verification_token === "string" && !signature) {
      if (process.env.NOTION_WEBHOOK_LOG_VERIFICATION === "1") {
        console.warn(`[Notion Webhook] Verification token (paste into Notion, then store as NOTION_WEBHOOK_VERIFICATION_TOKEN): ${body.verification_token}`);
      } else {
        console.warn("[Notion Webhook] Verification request received. Set NOTION_WEBHOOK_LOG_VERIFICATION=1 and resend it from Notion to capture the token.");
      }
      return successResponse({ status: "verification_received" });
    }

    if (!secret) return errorResponse("Notion webhooks are not configured", 503);
    if (!verifyNotionSignature(raw, signature, secret)) return errorResponse("Invalid signature", 401);

    if (!body.workspace_id) return successResponse({ status: "ignored", reason: "no workspace_id" });

    const work = notionEventToPending(body);
    if (work.items.length === 0) return successResponse({ status: "ignored", reason: "event type not indexed" });

    const sources = await prisma.source.findMany({
      where: { type: "notion", config: { path: ["notionWorkspaceId"], equals: body.workspace_id } },
      select: { id: true, workspaceId: true },
    });

    const hint = { provider: "notion", eventId: body.id, eventType: body.type, entity: body.entity };
    let queued = 0;
    for (const source of sources) {
      // A deleted page disappears from search right away; pages below it go in the queued run.
      if (work.deleteNow.length > 0) await deleteDocuments({ sourceId: source.id, externalIds: work.deleteNow });
      const { job } = await queueHintedSync(source, work.items, { debounceMs: DEBOUNCE_MS, hint });
      if (!job.deduped) queued++;
    }
    return successResponse({ status: "queued", sources: sources.length, queued });
  } catch (error) {
    console.error("POST /api/webhooks/notion error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
