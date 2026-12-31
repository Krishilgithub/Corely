# 32 · Noviant inside Slack and Microsoft Teams (C8)

## What we built

- **Slack bot**: `/noviant <question>` ([app/api/bots/slack/commands](../app/api/bots/slack/commands/route.ts)), `@Noviant` mentions and DMs (Events API, hooked into B2's dispatcher via [lib/bots/slack/events.ts](../lib/bots/slack/events.ts)), "Helpful / Not helpful" buttons ([app/api/bots/slack/interactivity](../app/api/bots/slack/interactivity/route.ts)). Answers go in a thread with numbered citations linked to the source (`<url|[1]>`), a Sources list and an "Open in Noviant" button ([lib/bots/slack/format.ts](../lib/bots/slack/format.ts)).
- **Teams bot**: Bot Framework messaging endpoint ([app/api/bots/teams/messages](../app/api/bots/teams/messages/route.ts)) with JWT validation against the Bot Framework OpenID keys ([lib/bots/teams/jwt.ts](../lib/bots/teams/jwt.ts)), replies as Adaptive Cards 1.5 ([lib/bots/teams/card.ts](../lib/bots/teams/card.ts)) through the Bot Connector API ([lib/bots/teams/api.ts](../lib/bots/teams/api.ts)). App manifest template: [lib/bots/teams/manifest.template.json](../lib/bots/teams/manifest.template.json).
- **One answer pipeline** for both: [lib/bots/answer.ts](../lib/bots/answer.ts) (rate limit → `checkBudget` → retrieval with the asker's scope → `wrapSource` + `UNTRUSTED_CONTENT_RULES` → Claude → `sanitizeModelOutput` → `verifyCitations` → `recordLlmUsage` → saved ChatMessages). `bot.answer` audit event per answer (ids, counts, delivery; never content).
- **Conversations**: `ChatSession.channel = "slack" | "teams"`, `externalThreadId = "<channel>:<thread_ts>"` (Slack) or the Teams conversation id; one conversation per asker per thread ([lib/bots/sessions.ts](../lib/bots/sessions.ts)).
- **Identity**: [lib/bots/identity.ts](../lib/bots/identity.ts) — ExternalIdentity (`slack` user id / `microsoft` Entra object id) → else email ↔ active member → else a private, single-use link to `/dashboard/settings/workspace?botLink=…`, confirmed in [BotsSection](../app/dashboard/settings/components/BotsSection.tsx) (`POST /api/bots/link/preview`, `POST /api/bots/link`).
- **Settings**: "Noviant in Slack and Teams" on Settings → Workspace: status per bot, on/off, Slack channel-answer policy, Teams tenant id, the setup URLs, the caller's link status, and a Test button (`POST /api/bots/test`: Slack `auth.test` + scopes, Entra token for Teams). API: `GET/PATCH /api/bots` (settings in `workspace.settings.bots`).
- **Jobs**: `bots.slack.answer`, `bots.teams.answer` ([lib/jobs/register/bots.ts](../lib/jobs/register/bots.ts)), queued by the routes and started right after the response with `after()` ([lib/bots/queue.ts](../lib/bots/queue.ts)).

## Decisions

- **Channel visibility rule — Slack: "ephemeral unless workspace-public".** The answer is computed with the asker's full access. It is posted in the thread only when *every document given to the model* (not just the cited ones — the model may use uncited text) is workspace-public (source visibility "everyone" and not per-document restricted, or restricted with `anyone_in_workspace`), no earlier answer in that conversation used private content (saved sources carry `workspacePublic`), the channel is not Slack Connect (`conversations.info` `is_ext_shared`; lookup failure = not safe), and the admin hasn't chosen "always private". Otherwise it is `chat.postEphemeral` in the thread (or response_url ephemeral for `/noviant`) with a lock note. Chosen over "restrict to public sources" because Slack has ephemerals and askers get their full answer privately. Assumption (documented in the UI): members of the connected Slack workspace are members of the organisation; strict orgs pick "Only to the person who asked".
- **Teams: restrict, don't hide.** Teams has no ephemeral messages, so channel/group-chat answers search only workspace-public content (`workspacePublicAccess`: public sources ∩ asker's sources, no owned-source or principal grants). 1:1 chats use full access. The card says so.
- **Per-asker conversations in shared threads**: two people asking in one thread get separate ChatSessions, so one person's private answers never become the other's history.
- **Link tokens** reuse `oauth_states` (provider `bot-link:<provider>`): 32 random bytes, sha256 stored, 15-minute expiry, atomic single use, peek without consuming for the confirm screen. Links are only delivered privately (Slack ephemeral/DM, Teams 1:1). Confirming needs an explicit click that names both accounts, because a forwarded link would let the sender ask with the clicker's access. An identity already linked to someone else is never moved (409).
- **Workspace mapping**: Slack team → `Source.config.teamId` (oldest source first, the asker's membership decides); Teams tenant → `workspace.settings.bots.teams.tenantId` set by an admin (the bot tells unconnected tenants their id).
- **Jobs with `maxAttempts: 1`** and handlers that never throw: a retry could post twice. Stale jobs (>10 min) are dropped instead of answering late (Vercel cron runs daily). Questions are encrypted in the job payload (`lib/crypto`).
- **Event dedupe**: Slack/Bot Framework re-deliveries are dropped with a one-hour `rate_limits` key per message/activity, plus a job dedupe key.
- LLM usage is recorded with feature `"ask"` (the `UsageFeature` union has no `"bot"`).

## Gotchas

- Slack read methods (`conversations.info`, `users.info`) don't take JSON bodies — they go through the connector's `SlackClient` (query params); `chat.*` use JSON POST.
- B2's dispatcher test counts handlers; registering the bot handlers in `ensureDefaultHandlers` changed the app_mention count 3 → 4 (test updated).
- Bot Framework keys carry `endorsements`; a key must be endorsed for `msteams`. The `serviceurl` claim must match the activity's `serviceUrl`, and outbound calls only go to Microsoft hosts.
- The JWKS cache refreshes on an unknown `kid` at most every 5 minutes (tests must reuse a key id).
- Route files may only export handlers/config: helper constants stay unexported.
- Slack mrkdwn: escape `&<>`, `|` breaks `<url|label>`; headings must become `**x**` before the bold/italic pass.

## How to test it

```
npx vitest run lib/bots app/api/bots
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run lib/bots app/api/bots modules/sources/connectors/slack-events.test.ts app/api/webhooks/slack
```
Covers: signature + 5-min window, `/noviant` ack → encrypted queued job, response_url/postMessage delivery (mocked fetch), thread → session continuity, link tokens (single use, expiry, membership, conflict), the visibility rule (DB), answer pipeline (mocked Claude/search: sanitising, citations, usage, history taint), Teams JWT with a local JWKS and via stubbed OpenID metadata, Adaptive Card rendering, feedback only by the asker.
Manually: Settings → Workspace → "Noviant in Slack and Teams" → Test Slack / Test Teams.

## Still open (owner)

**Slack app** (api.slack.com/apps → your Noviant app), manifest additions:
```yaml
features:
  bot_user: { display_name: Noviant, always_online: true }
  slash_commands:
    - command: /noviant
      url: https://noviant.krishilagrawal.dev/api/bots/slack/commands
      description: Ask Noviant about your company's tools
      usage_hint: "[question]"
      should_escape: false
  app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false }
oauth_config:
  scopes:
    bot: [commands, app_mentions:read, chat:write, im:history, im:read, users:read, users:read.email]   # plus the connector's read scopes
settings:
  event_subscriptions:
    request_url: https://noviant.krishilagrawal.dev/api/webhooks/slack
    bot_events: [app_mention, message.im]   # plus the connector's message.channels etc.
  interactivity:
    is_enabled: true
    request_url: https://noviant.krishilagrawal.dev/api/bots/slack/interactivity
```
Then `SLACK_BOT_SCOPES` must include `commands`, `app_mentions:read`, `chat:write` and every workspace must **reconnect Slack** (Settings shows "Reconnect Slack" until then). Env: `SLACK_SIGNING_SECRET` (already used by the Events route).

**Microsoft Teams / Azure**:
1. Azure portal → Create "Azure Bot" (type Single Tenant recommended; Multi Tenant creation is deprecated). Note the Microsoft App ID; create a client secret (App registration → Certificates & secrets).
2. Bot → Configuration → Messaging endpoint `https://noviant.krishilagrawal.dev/api/bots/teams/messages`; Channels → add Microsoft Teams.
3. Env: `MICROSOFT_APP_ID`, `MICROSOFT_APP_PASSWORD`, `MICROSOFT_APP_TENANT_ID` (the bot's tenant for single-tenant; empty for multi-tenant).
4. Fill `lib/bots/teams/manifest.template.json` (`{{TEAMS_APP_ID}}` = a new GUID, `{{MICROSOFT_APP_ID}}`, `{{APP_URL}}`, `{{APP_HOST}}`), add 192×192 `color.png` and 32×32 `outline.png`, zip the three files and upload in Teams admin center → Manage apps (or Developer Portal).
5. In Noviant: Settings → Workspace → Microsoft Entra tenant ID.
6. Single-tenant bots only answer their own tenant; serving customers' tenants needs a multi-tenant bot or one bot registration per customer (decision for the owner). Government clouds (different issuer/endpoints) are not supported.

**Other areas**: `SLACK_BOT_SCOPES` (B2's slack-api.ts) needs the scopes above; the Slack connector should skip Noviant's own bot messages so answers aren't re-indexed; `UsageFeature` could gain `"bot"`; `route-auth.test.ts` needs `verifyBotFrameworkRequest` in GUARD_CALLS. Vercel `maxDuration` of B2's events route bounds `after()` answers for mentions/DMs.
