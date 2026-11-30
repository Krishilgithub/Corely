/**
 * POST /api/webhooks/gmail — Gmail push notifications delivered by a Google Cloud Pub/Sub push
 * subscription (CON-05).
 *
 * Each Gmail source keeps a users.watch on its mailbox that publishes to GMAIL_PUBSUB_TOPIC
 * (modules/sources/connectors/gmail-push.ts). Pub/Sub POSTs { message: { data, messageId },
 * subscription } with `Authorization: Bearer <Google-signed OIDC token>`. verifyGmailPushWebhook
 * checks the token (Google's keys, issuer accounts.google.com, audience = this URL or
 * GMAIL_PUBSUB_AUDIENCE, email = GMAIL_PUBSUB_SERVICE_ACCOUNT, verified). The data is
 * { emailAddress, historyId }; every Gmail source watching that mailbox gets a debounced, hinted
 * `source.sync` (trigger "webhook").
 *
 * Answers: 404 when push isn't configured, 401 for a bad token, 200 otherwise (also for a message we
 * can't use, so Pub/Sub doesn't redeliver it forever).
 */
import { NextRequest } from "next/server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { gmailPushConfig, parseGmailPushMessage, queueGmailPushSync, verifyGmailPushWebhook } from "@/modules/sources/connectors/gmail-push";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY = 64 * 1024;

export async function POST(request: NextRequest) {
  try {
    if (!gmailPushConfig()) return errorResponse("Gmail push notifications are not configured", 404);
    if (!(await verifyGmailPushWebhook(request.headers.get("authorization")))) return errorResponse("Unauthorized", 401);

    const raw = await request.text();
    if (raw.length > MAX_BODY) return successResponse({ status: "ignored" });
    let body: unknown = null;
    try {
      body = JSON.parse(raw);
    } catch {
      return successResponse({ status: "ignored" });
    }
    const message = parseGmailPushMessage(body);
    if (!message) return successResponse({ status: "ignored" });

    const sources = await queueGmailPushSync(message);
    return successResponse({ status: sources > 0 ? "queued" : "no_source", sources });
  } catch (error) {
    console.error("POST /api/webhooks/gmail error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
