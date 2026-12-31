/**
 * POST /api/bots/slack/commands — the `/noviant <question>` slash command (C8).
 *
 * Slack app setup (owner): Slash Commands → Create "/noviant", Request URL = appUrl("/api/bots/slack/commands").
 * Same signing secret as the Events API (SLACK_SIGNING_SECRET).
 *
 * Verifies the request (v0 HMAC, 5-minute timestamp window, timing-safe), acknowledges within
 * Slack's 3 seconds with a private "looking that up" note, and queues `bots.slack.answer`, which
 * answers through chat.postMessage (in the channel) or the command's response_url (privately).
 * Identity, permissions and the channel-visibility rule live in lib/bots/slack/handler.ts.
 */
import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-response";
import { prisma } from "@/lib/db";
import { verifySlackSignature } from "@/modules/sources/connectors/slack-events";
import { BOT_MAX_QUESTION_CHARS, slackSigningSecret } from "@/lib/bots/settings";
import { isSlackResponseUrl } from "@/lib/bots/slack/api";
import { buildSlackAskPayload, SLACK_ANSWER_JOB, SLACK_HELP_TEXT, SLACK_NOT_CONNECTED_TEXT } from "@/lib/bots/slack/handler";
import { enqueueBotJob } from "@/lib/bots/queue";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
/** The answer runs after the response (next/server `after`). */
export const maxDuration = 120;

const MAX_BODY_BYTES = 64 * 1024;

function ephemeral(text: string) {
  return NextResponse.json({ response_type: "ephemeral", text });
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

    const form = new URLSearchParams(raw);
    // Slack's periodic certificate check.
    if (form.get("ssl_check") === "1") return new NextResponse(null, { status: 200 });

    const teamId = form.get("team_id") ?? "";
    const userId = form.get("user_id") ?? "";
    const channelId = form.get("channel_id") ?? "";
    const responseUrl = form.get("response_url");
    const text = (form.get("text") ?? "").trim();
    if (!teamId || !userId || !channelId || !isSlackResponseUrl(responseUrl)) return errorResponse("Invalid command payload", 400);

    if (!text || /^help$/i.test(text)) return ephemeral(SLACK_HELP_TEXT);
    if (text.length > BOT_MAX_QUESTION_CHARS) return ephemeral(`Keep questions under ${BOT_MAX_QUESTION_CHARS} characters.`);

    const source = await prisma.source.findFirst({
      where: { type: "slack", config: { path: ["teamId"], equals: teamId } },
      orderBy: { createdAt: "asc" },
      select: { workspaceId: true },
    });
    if (!source) return ephemeral(SLACK_NOT_CONNECTED_TEXT);

    const payload = buildSlackAskPayload({
      kind: "command",
      teamId,
      slackUserId: userId,
      channelId,
      threadTs: null,
      question: text,
      responseUrl,
    });
    await enqueueBotJob(SLACK_ANSWER_JOB, payload, { workspaceId: source.workspaceId });
    return ephemeral("Looking that up in Noviant…");
  } catch (error) {
    console.error("POST /api/bots/slack/commands error:", error instanceof Error ? error.name : "error");
    return ephemeral("Noviant couldn't take that question right now. Try again in a moment.");
  }
}
