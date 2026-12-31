/**
 * POST /api/bots/slack/interactivity — Slack Interactivity Request URL (C8).
 *
 * Slack app setup (owner): Interactivity & Shortcuts → On, Request URL = appUrl("/api/bots/slack/interactivity").
 *
 * Handles the "Helpful" / "Not helpful" buttons on Noviant's answers: verified like every Slack
 * request, then the rating is saved on the answer through the same path as the web app
 * (ChatMessage.feedback + the `chat.feedback` event). Only the person who asked can rate an answer
 * (bot conversations are private to the asker). "Open in Noviant" is a link button; Slack still
 * sends it here, and it is simply acknowledged. Slack wants a 200 within 3 seconds; the
 * "thanks" reply goes out after the response.
 */
import { NextRequest, NextResponse, after } from "next/server";
import { errorResponse } from "@/lib/api-response";
import { verifySlackSignature } from "@/modules/sources/connectors/slack-events";
import { slackSigningSecret } from "@/lib/bots/settings";
import { isSlackResponseUrl, postToResponseUrl } from "@/lib/bots/slack/api";
import { FEEDBACK_NEGATIVE_ACTION, FEEDBACK_POSITIVE_ACTION, renderSlackNotice } from "@/lib/bots/slack/format";
import { recordChatFeedback } from "@/lib/bots/feedback";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 256 * 1024;

interface BlockActionsPayload {
  type?: string;
  user?: { id?: string; team_id?: string };
  team?: { id?: string };
  response_url?: string;
  actions?: Array<{ action_id?: string; value?: string }>;
}

function replyLater(responseUrl: string | undefined, text: string) {
  if (!isSlackResponseUrl(responseUrl)) return;
  try {
    after(() => postToResponseUrl(responseUrl, renderSlackNotice(text), { responseType: "ephemeral", replaceOriginal: false }).catch(() => undefined));
  } catch {
    // outside a request (tests): skip the courtesy reply
  }
}

export async function POST(request: NextRequest) {
  try {
    const signingSecret = slackSigningSecret();
    if (!signingSecret) return errorResponse("Slack is not configured", 503);

    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);
    const ok = verifySlackSignature({
      rawBody: raw,
      timestamp: request.headers.get("x-slack-request-timestamp"),
      signature: request.headers.get("x-slack-signature"),
      signingSecret,
    });
    if (!ok) return errorResponse("Invalid signature", 401);

    let payload: BlockActionsPayload;
    try {
      payload = JSON.parse(new URLSearchParams(raw).get("payload") ?? "");
    } catch {
      return errorResponse("Invalid payload", 400);
    }
    if (payload.type !== "block_actions") return new NextResponse(null, { status: 200 });

    const action = (payload.actions ?? []).find(
      (a) => a.action_id === FEEDBACK_POSITIVE_ACTION || a.action_id === FEEDBACK_NEGATIVE_ACTION
    );
    const slackUserId = payload.user?.id;
    if (!action || !slackUserId || typeof action.value !== "string") return new NextResponse(null, { status: 200 });

    const result = await recordChatFeedback({
      provider: "slack",
      externalId: slackUserId,
      channel: "slack",
      messageId: action.value,
      feedback: action.action_id === FEEDBACK_POSITIVE_ACTION ? "positive" : "negative",
    });
    replyLater(
      payload.response_url,
      result === "saved" ? "Thanks, your feedback helps Noviant improve." : "Only the person who asked can rate this answer."
    );
    return new NextResponse(null, { status: 200 });
  } catch (error) {
    console.error("POST /api/bots/slack/interactivity error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
