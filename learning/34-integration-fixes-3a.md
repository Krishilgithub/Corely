# 34 · Integration fixes after Wave 3a

Wave 3b, agent W3F. Fourteen loose ends Wave 3a agents reported, where one area's change needed
another area to follow.

## What we built

- **One Slack scope list.** `SLACK_BOT_SCOPES` in
  [`slack-api.ts`](../modules/sources/connectors/slack-api.ts) now holds ingestion scopes, `chat:write`
  (workflow posts) and the bot's `commands`, `app_mentions:read`, `im:history`, `im:read`, `users:read`,
  `users:read.email`. [`/api/sources/slack/connect`](../app/api/sources/slack/connect/route.ts) requests
  exactly that list (it used to append `chat:write` itself).
- **No self-indexing.** The Slack connector ([`slack.ts`](../modules/sources/connectors/slack.ts),
  `isOwnBotMessage`) drops Noviant's own messages: the installed bot's `bot_id` and bot user from
  `auth.test`, or `app_id` = `SLACK_APP_ID` when set. Bot answers in threads, approved workflow posts
  and their files never become sources. A root whose only replies are Noviant's (`reply_users` = the
  bot) stays in its day document as a plain message; a Noviant post that people replied to keeps the
  people's replies.
- **Feedback in retrieval.** [`lib/retrieval/hybrid.ts`](../lib/retrieval/hybrid.ts) `applyFeedbackBoost`
  multiplies each eligible candidate's score by `feedbackBoost(documentIds)` (lib/memory/feedback.ts,
  1 ± 0.15, clamped again to 0.8–1.2) after fusion and rerank, before MMR. `diagnostics.feedbackBoosted`
  counts the candidates it moved.
- **Home:** `<HomeInsightsCard variant="panel" />` in the desktop grid; "Workspace signals → View all"
  opens `/dashboard/insights?view=health`.
- **source-sync** no longer queues `projects.refresh`; `finishSyncRun` emits `source.synced` and
  `memory.pipeline` (lib/jobs/register/memory-insights.ts) matches projects, extracts memory and queues
  insights. The `projects.refresh` handler stays registered so already-queued jobs drain.
- **Scheduler safety net:** `schedulerTick` calls `ensureWorkflowScheduler()` (lib/jobs/scheduler.ts):
  when enabled workflows have a `nextRunAt` and no `workflows.schedule` job is queued or running, it
  calls `ensureSchedulerQueued(earliest nextRunAt)`.
- **Usage feature `bot`:** `USAGE_FEATURES` / `USAGE_FEATURE_LABELS` in [`lib/usage.ts`](../lib/usage.ts);
  lib/bots/answer.ts records its Claude call as `bot`; `getUsageSummary().byFeature` carries a `label`.
- **Workflow HTTP allow-list UI:**
  [`WorkflowHttpAllowlist.tsx`](../app/dashboard/settings/components/WorkflowHttpAllowlist.tsx) in
  Settings → AI, on the existing `/api/workflows/settings` (read: `projects:read`, save:
  `settings:manage`; env hosts shown read-only).
- **Copy:** the GitHub "all repositories" option says what the connector really does (every repository
  the account can see); the picker says it lists up to 1,000. Enterprise no longer sells SSO;
  `INCLUDED_IN_EVERY_PLAN` lists SSO/SCIM/two-factor, matching the pricing FAQ.
- **Project memory freshness** uses `freshnessReferenceDate` (document's edit time in its tool, then
  index time; hand-written memories use `occurredAt`) — `app/api/projects/[id]/memory/freshness.ts`.
- **Password change** is audited with `logAudit` (hash chain, user agent, IP) instead of a raw
  `auditLog.create`.
- **Duplicate a Google source** copies the encrypted `accessToken`/`refreshToken`/`tokenExpiry` only
  when the caller connected the original; anyone else gets 403 "Connect Google with your own account".
  No saved grant → 409 "reconnect first".
- **Compliance:** user export and erasure find memories by `OrgMemory.authorId`, plus legacy rows
  (`authorId` null, no document, `sourceName` = name/email).

## Decisions

- **Duplicate: copy for the owner, refuse for others.** Copying tokens for anyone who can read the
  source would hand them a source that reads another person's Google account with folders they
  choose. Refusing everyone would leave the "add another Drive folder" button broken. Owner-only
  matches who could connect that account anyway. Both copies share one Google grant; Noviant never
  revokes grants on disconnect, so removing one copy doesn't break the other.
- **Boost after rerank, not before.** Boosting before rerank would be washed out by the 0.6 rerank
  weight and could change which 24 candidates get reranked. Boosting the final scores of already
  eligible candidates keeps the "never widens results" property obvious.
- **Scheduler net checks for a live job first.** `ensureSchedulerQueued` dedupes per minute of `runAt`,
  so calling it on every tick would pile up hourly jobs; the count makes the tick a no-op normally.
- **Bot-only threads keep their root.** Dropping bot replies alone would delete a thread document and
  lose the human message that started it (it is excluded from day documents as a thread root).
  `reply_users` tells us without an extra API call.
- **Enterprise card**: "Seats agreed with you · Unlimited sources, documents and questions · Invoiced
  billing" — true to `resolvePlan` (Enterprise limits are all null except seats).

## Gotchas

- Next.js route files may only export handlers and route config, so the freshness helper lives in
  its own file next to the route.
- `auth.test` returns `bot_id` only for bot tokens; the cursor now stores it as `botId`.
- `/api/usage`'s `myAnswersThisMonth` still counts only `feature: "ask"`; bot answers are not in it.

## How to test it

```bash
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run modules/sources/connectors/slack-own-bot.test.ts app/api/sources/slack/connect \
  lib/retrieval/feedback-boost.test.ts lib/jobs/scheduler-workflows.test.ts lib/usage-features.test.ts \
  "app/api/sources/[sourceId]/duplicate" app/api/settings/password "app/api/projects/[id]/memory" lib/compliance
```

UI: Settings → AI (allow-list card at the bottom); Home on a wide screen ("Found in your content"
panel next to "Workspace signals").

## Still open

- **Owner: every Slack workspace connected before this must reconnect Slack** (Sources → Slack →
  Reconnect) to grant `chat:write`, `commands` and `app_mentions:read`. Add the same scopes to the
  Slack app's OAuth & Permissions page (learning/21-slack-notion.md has the manifest). Optional env
  `SLACK_APP_ID` (the app's id, `A…`) also skips messages the app posts through other tokens.
- `/api/usage` (`myAnswersThisMonth`) could count `feature: { in: ["ask", "bot"] }` — owned elsewhere.
- Duplicating non-Google sources still makes a copy without tokens (unchanged); the UI only offers
  duplicate for Google Drive.
