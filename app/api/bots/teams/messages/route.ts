/**
 * POST /api/bots/teams/messages — the Azure Bot messaging endpoint for Microsoft Teams (C8).
 *
 * Owner setup: Azure Bot resource → Configuration → Messaging endpoint = appUrl("/api/bots/teams/messages"),
 * Microsoft Teams channel enabled, and MICROSOFT_APP_ID / MICROSOFT_APP_PASSWORD (/ MICROSOFT_APP_TENANT_ID
 * for single-tenant bots) set. See learning/32-bots.md and lib/bots/teams/manifest.template.json.
 *
 * Every activity must carry a valid Bot Framework JWT (lib/bots/teams/jwt.ts: OpenID keys, issuer,
 * our app id as audience, channel endorsement, serviceUrl claim). Questions are queued as
 * `bots.teams.answer` and answered after the response (Bot Framework expects a reply within 15 s);
 * "Helpful / Not helpful" card actions are recorded inline.
 */
import { NextRequest, NextResponse, after } from "next/server";
import { errorResponse } from "@/lib/api-response";
import { teamsBotEnv } from "@/lib/bots/settings";
import { BotAuthError, verifyBotFrameworkRequest } from "@/lib/bots/teams/jwt";
import { replyToActivity } from "@/lib/bots/teams/api";
import { recordChatFeedback } from "@/lib/bots/feedback";
import { buildTeamsAskPayload, teamsFeedbackOf, teamsQuestion, TEAMS_ANSWER_JOB, type TeamsActivity } from "@/lib/bots/teams/handler";
import { enqueueBotJob } from "@/lib/bots/queue";
import { rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

const MAX_BODY_BYTES = 256 * 1024;

const ok = () => new NextResponse(null, { status: 200 });

export async function POST(request: NextRequest) {
  try {
    const env = teamsBotEnv();
    if (!env) return errorResponse("Microsoft Teams is not configured", 503);

    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);
    let activity: TeamsActivity;
    try {
      activity = JSON.parse(raw);
    } catch {
      return errorResponse("Invalid JSON", 400);
    }

    try {
      await verifyBotFrameworkRequest({
        authorization: request.headers.get("authorization"),
        appId: env.appId,
        channelId: activity.channelId,
        serviceUrl: activity.serviceUrl,
      });
    } catch (err) {
      if (err instanceof BotAuthError) return errorResponse("Unauthorized", 401);
      throw err;
    }

    // Only Teams; other Bot Framework channels (Web Chat, Emulator…) are not supported.
    if (activity.channelId !== "msteams") return ok();

    const feedback = teamsFeedbackOf(activity);
    if (feedback) {
      const aad = activity.from?.aadObjectId;
      const result = aad
        ? await recordChatFeedback({ provider: "microsoft", externalId: aad, channel: "teams", ...feedback })
        : "not_allowed";
      const text = result === "saved" ? "Thanks, your feedback helps Noviant improve." : "Only the person who asked can rate this answer.";
      if (activity.serviceUrl && activity.conversation?.id && activity.id) {
        const target = { serviceUrl: activity.serviceUrl, conversationId: activity.conversation.id, activityId: activity.id };
        try {
          after(() => replyToActivity(env, { ...target, activity: { type: "message", text, textFormat: "plain" } }).catch(() => undefined));
        } catch {
          // outside a request (tests)
        }
      }
      return ok();
    }

    const question = teamsQuestion(activity);
    if (!question) return ok(); // conversationUpdate, typing, reactions, other channels…
    // Bot Framework re-sends activities it thinks failed: answer each one once.
    const seen = await rateLimit({ key: `bot:teams:activity:${question.conversationId}:${question.activityId}`, limit: 1, windowSec: 3600 });
    if (!seen.success) return ok();

    await enqueueBotJob(TEAMS_ANSWER_JOB, buildTeamsAskPayload(question), {
      dedupeKey: `${TEAMS_ANSWER_JOB}:${question.conversationId}:${question.activityId}`,
    });
    return ok();
  } catch (error) {
    console.error("POST /api/bots/teams/messages error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
