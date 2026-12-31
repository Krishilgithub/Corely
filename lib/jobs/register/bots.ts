/**
 * Job handlers owned by C8 (Noviant in Slack and Microsoft Teams). Called once from lib/jobs/handlers.ts.
 *
 *   bots.slack.answer  answer one Slack question (slash command, @mention, DM)   lib/bots/slack/handler.ts
 *   bots.teams.answer  answer one Teams message (1:1, channel @mention, group)   lib/bots/teams/handler.ts
 *
 * The Slack Events API handlers (app_mention, message.im) are registered on the Slack dispatcher
 * itself (modules/sources/connectors/slack-events.ts → lib/bots/slack/events.ts), because events
 * arrive in the webhook route, not in a job runner.
 */
import { registerJobHandler } from "../registry";
import { handleSlackAsk, SLACK_ANSWER_JOB, type SlackAskPayload } from "@/lib/bots/slack/handler";
import { handleTeamsAsk, TEAMS_ANSWER_JOB, type TeamsAskPayload } from "@/lib/bots/teams/handler";

export function register(): void {
  registerJobHandler<SlackAskPayload>(SLACK_ANSWER_JOB, async (payload) => handleSlackAsk(payload));
  registerJobHandler<TeamsAskPayload>(TEAMS_ANSWER_JOB, async (payload) => handleTeamsAsk(payload));
}
