/**
 * POST /api/webhooks/slack — Slack Events API endpoint (CON-05).
 *
 * Setup (owner): in the Slack app, Event Subscriptions → Request URL = appUrl("/api/webhooks/slack"),
 * and set SLACK_SIGNING_SECRET (Basic Information → Signing Secret). See learning/21-slack-notion.md.
 *
 * Every request is verified (v0 HMAC of "v0:<timestamp>:<raw body>" with the signing secret, timestamp
 * within 5 minutes, timing-safe compare). `url_verification` is answered with the challenge.
 * `event_callback` goes to the dispatcher (modules/sources/connectors/slack-events.ts), whose handlers
 * only record work and enqueue jobs, so Slack gets its 200 well inside its 3-second limit.
 */
import { NextRequest, NextResponse } from "next/server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { dispatchSlackEvent, verifySlackSignature, type SlackEventEnvelope } from "@/modules/sources/connectors/slack-events";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 512 * 1024;

export async function POST(request: NextRequest) {
  try {
    const signingSecret = process.env.SLACK_SIGNING_SECRET?.trim();
    if (!signingSecret) return errorResponse("Slack events are not configured", 503);

    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);

    const ok = verifySlackSignature({
      rawBody: raw,
      timestamp: request.headers.get("x-slack-request-timestamp"),
      signature: request.headers.get("x-slack-signature"),
      signingSecret,
    });
    if (!ok) return errorResponse("Invalid signature", 401);

    let body: { type?: string; challenge?: unknown; event?: SlackEventEnvelope["event"] };
    try {
      body = JSON.parse(raw);
    } catch {
      return errorResponse("Invalid JSON", 400);
    }

    if (body.type === "url_verification") {
      // Slack expects the challenge back in the body (plain JSON, not our API envelope).
      return NextResponse.json({ challenge: typeof body.challenge === "string" ? body.challenge : "" });
    }
    if (body.type !== "event_callback" || !body.event) return successResponse({ status: "ignored" });

    const retry = request.headers.get("x-slack-retry-num");
    const result = await dispatchSlackEvent(body as SlackEventEnvelope, { retryNum: retry && /^\d+$/.test(retry) ? Number(retry) : null });
    return successResponse({ status: "ok", ...result });
  } catch (error) {
    console.error("POST /api/webhooks/slack error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
