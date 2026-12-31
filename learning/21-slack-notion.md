# 21 · Slack and Notion connectors on the pipeline

Wave 2, agent B2. Closes CON-05, CON-06, CON-09, CON-13, CON-16, CON-18 and AI-13 for Slack and Notion, plus their part of CON-02.

## What we built

- **Slack connector** ([`modules/sources/connectors/slack.ts`](../modules/sources/connectors/slack.ts)) on the shared pipeline (`ConnectorSync`, `runId`, `access` on every upsert).
  - One document per **thread** (root + replies) and per **channel-day (UTC)** of non-thread messages, pre-chunked **one chunk per message** with the message's own time as `sourceUpdatedAt` (AI-13). Pure builders in [`slack-format.ts`](../modules/sources/connectors/slack-format.ts).
  - All conversations the bot is a member of: public, private, group DMs, DMs with the bot, archived ones too. Full cursor pagination of `conversations.list/history/replies/members` and `users.list/info` ([`slack-api.ts`](../modules/sources/connectors/slack-api.ts)): 429 → `Retry-After`, per-method tier limiter (Tier 2 = 20/min, 3 = 50, 4 = 100).
  - Incremental by per-channel latest ts in `Source.syncCursor.channels`, with a 7-day lookback so new replies to recent threads are seen. Weekly full pass per channel that sweeps deleted messages/threads/files. Every run drops channels the bot left or that were deleted.
  - Files (CON-16): text files, snippets, Markdown/CSV/JSON/code, PDF and DOCX shared in messages become `slack:<channel>:file:<id>` documents ([`slack-notion-files.ts`](../modules/sources/connectors/slack-notion-files.ts): 10 MB cap, host allowlist, PDF/DOCX/text extractors).
  - Access (CON-02): public channels → `source`; private channels, MPIMs, DMs → `restricted` to their members (`external_user`/`slack` + their email when Slack shares it). Slack users whose email matches a member of the same Noviant workspace get an `ExternalIdentity` ([`slack-notion-identity.ts`](../modules/sources/connectors/slack-notion-identity.ts)).
- **Slack Events API** [`app/api/webhooks/slack`](../app/api/webhooks/slack/route.ts): v0 HMAC signature + 5-minute window, `url_verification`, then the **dispatcher** in [`slack-events.ts`](../modules/sources/connectors/slack-events.ts). `onSlackEvent(type, name, handler)` lets other features (the Wave 3 bot) hook in. The built-in indexing handler turns `message` (new/edited/deleted/replies), `channel_deleted/left`, `member_joined/left_channel`, `*_unarchive`, `file_deleted` into targeted work.
- **Notion connector** ([`notion.ts`](../modules/sources/connectors/notion.ts), pure parts in [`notion-blocks.ts`](../modules/sources/connectors/notion-blocks.ts)): Notion-Version pinned to `2025-09-03`; database rows through `dataSources.query` (CON-18). Full block tree (tables with header row, toggles, callouts, to-dos, code, equations, columns, synced blocks via their original, bookmarks/captions; child pages and child databases are their own documents), row properties as `Name: value` lines, text of small Notion-hosted file/PDF blocks. `sourceUpdatedAt = last_edited_time`. Incremental by `last_edited_time` cursor (search newest-first + `on_or_after` row filter); full listing daily with `purgeUnseen`. Metadata: parent type/id (rows hang under the page their database sits on, so project page scopes include them), data source/database ids, Notion workspace.
- **Notion webhooks** ([`app/api/webhooks/notion`](../app/api/webhooks/notion/route.ts), mapping in [`notion-webhooks.ts`](../modules/sources/connectors/notion-webhooks.ts)): page events → re-read the page; `page.deleted` → document removed at once and the subtree (sub-pages, rows of databases on it) in the queued run; database/data source events → rows edited since the event; deletes → its rows.
- **Pending inbox + follow-ups** ([`slack-notion-state.ts`](../modules/sources/connectors/slack-notion-state.ts), [`lib/jobs/register/slack-notion.ts`](../lib/jobs/register/slack-notion.ts)): webhooks append work to `Source.syncCursor.pending` (atomic jsonb UPDATE, deduped, capped at 500 → "overflow" = normal incremental), then queue a debounced `source.sync` (trigger `webhook`). The connector drains it at run start and puts it back if the run fails. Job `slack-notion.followup-sync` queues another sync after the running one (used when a webhook lands mid-run and when a run stops at its time budget).
- **Callbacks**: `assertWithinLimit("sources")` before creating a source (`?error=plan_limit`), reconnect updates the same source (Slack: same team; Notion: same Notion workspace), `ExternalIdentity` for the connecting user (Slack `authed_user` + email; Notion owner user), `enqueueSourceSync(source, "connect")` instead of inline syncing, `logAudit(source.connect|source.reconnect)`. Slack stores granted `scope`, `botUserId`, `teamId` in `Source.config`.

## Decisions

- **Threads and channel-days, not channels.** A thread is the unit people cite; a day groups chit-chat without making a document per message. Days are UTC so a document id never depends on who looks at it.
- **Per-message chunks** instead of the chunker, so each chunk has its own time and permalink (chunk metadata: `messageTs`, `author`, `url`). Very long messages are split, keeping the same time.
- **Per-channel sweep instead of `purgeUnseen` for Slack.** A big workspace's first sync spans several runs (time budget, rate limits). The pass remembers the run start it began in; at the end, documents of that channel with `lastSeenAt` before it are deleted. That stays correct across runs; `purgeUnseen` would delete what earlier runs of the same pass indexed. Notion uses `purgeUnseen`: an unchanged page costs no block fetch (its stored text is re-upserted, which only marks it seen), so a continued full run quickly re-covers what the stopped one did.
- **Pending inbox in `syncCursor`, not in the job payload.** `enqueueSourceSync` dedupes per source; a hint given while a sync is queued or running would be lost. The inbox survives both, and the follow-up job closes the "running" gap.
- **Time budget** (`CONNECTOR_SYNC_BUDGET_MS`, default 200 s): Vercel kills functions at 300 s; stopping early saves cursors and returns `partial` ("still catching up") plus a follow-up.
- **Notion `last_edited_time` has minute precision.** Incremental windows overlap by 5 minutes, and an indexed copy is reused only if it was read at least a minute after its edit time (`canReuseIndexed`). Full runs still re-read pages older than `NOTION_REREAD_DAYS` (7) so synced blocks and files catch up.
- **Never fetch external URLs.** Only Notion-hosted files (`type: "file"`, S3/notion hosts) and `files.slack.com` (with the bot token) are downloaded; external links stay text.
- **Email-matched identities never move.** An `ExternalIdentity` created by email match is never re-linked to someone else; only a verified OAuth connect may take it over.
- **Bot never joins channels.** People invite it; that is the consent model for what Noviant reads.

## Gotchas

- Slack apps created after 2025-05-29 that are **not Marketplace-approved** get **1 request/minute, 15 messages** on `conversations.history`/`replies` when installed in other workspaces. Set `SLACK_HISTORY_REQUESTS_PER_MINUTE=1` for such installs; the sync still works (429s honour `Retry-After`) but a backfill takes many follow-up runs. Internal (single-workspace) apps and Marketplace apps keep Tier 3.
- `conversations.history` returns replies only as `thread_broadcast` copies and keeps old thread roots out of an `oldest=` window, so polling cannot see a new reply to a thread older than the lookback. Events cover that; the weekly pass is the safety net.
- History `latest`/`oldest` are exclusive unless `inclusive=true`, which makes **both** inclusive; day rebuilds use `00:00:00.000000`–`23:59:59.999999`.
- A thread root that got its first reply must leave its day document: every thread refresh also rebuilds the root's day.
- Next.js route files may only export handlers and config, so `SLACK_BOT_SCOPES` lives in `slack-api.ts`.
- Injected API objects: pass `listChildren` as a closure, not `this.api.listChildren` (unbound method).
- Legacy Slack documents (`slack-channel-<id>`, one per channel) are deleted by the first sync on the new connector; legacy Notion documents keep their ids (page id) and are updated in place.

## How to test it

```bash
DB=postgresql://postgres@localhost:5433/corely_test
npx vitest run modules/sources/connectors/slack-format.test.ts modules/sources/connectors/slack-api.test.ts \
  modules/sources/connectors/slack-events.test.ts modules/sources/connectors/notion-blocks.test.ts
TEST_DATABASE_URL=$DB DATABASE_URL=$DB npx vitest run modules/sources/connectors/slack.test.ts \
  modules/sources/connectors/notion.test.ts app/api/webhooks lib/jobs/register/slack-notion.test.ts
```

By hand: connect Slack/Notion from Sources, watch `select type,status,payload from jobs order by created_at desc`, then `sync_cursor` on the source. Slack events: post in a channel the bot is in; a `source.sync` with trigger `webhook` appears ~20 s later and only that day/thread is re-embedded.

## Still open

**Owner — Slack app** (api.slack.com/apps → Create from manifest), then set `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET` on Vercel. Existing Slack sources must be **reconnected** to grant the new scopes (until then private channels/DMs/files are skipped and the run says which scope is missing).

```yaml
display_information:
  name: Noviant
features:
  bot_user:
    display_name: Noviant
    always_online: false
oauth_config:
  redirect_urls:
    - https://noviant.krishilagrawal.dev/api/sources/slack/callback
  scopes:
    bot: [channels:read, channels:history, groups:read, groups:history, mpim:read, mpim:history,
          im:read, im:history, users:read, users:read.email, files:read]
settings:
  event_subscriptions:
    request_url: https://noviant.krishilagrawal.dev/api/webhooks/slack
    bot_events: [message.channels, message.groups, message.im, message.mpim, channel_deleted, channel_left,
                 group_deleted, group_left, channel_unarchive, group_unarchive, member_joined_channel,
                 member_left_channel, file_deleted]
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false   # the connector stores one non-expiring bot token
```

Wave 3 (Slack bot) adds `app_mentions:read`, `chat:write` (and `app_mention`/`message.im` handling) and registers its handler with `onSlackEvent`. Distributing the app to other workspaces needs "Manage distribution" enabled (and Marketplace review to avoid the history rate limit).

**Owner — Notion integration** (notion.so/profile/integrations → New integration → Public): redirect URI `https://noviant.krishilagrawal.dev/api/sources/notion/callback`; capabilities *Read content* and *Read user information including email addresses* (no insert/update); set `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET`. Webhooks tab: URL `https://noviant.krishilagrawal.dev/api/webhooks/notion`, API version 2025-09-03, events `page.created, page.content_updated, page.properties_updated, page.moved, page.deleted, page.undeleted, data_source.*` and `database.*` (created, content_updated, moved, deleted, undeleted, schema_updated); verify with `NOTION_WEBHOOK_LOG_VERIFICATION=1` once, then set `NOTION_WEBHOOK_VERIFICATION_TOKEN` (see 12-jobs-pipeline.md).

Optional tuning env vars: `SLACK_EVENTS_DEBOUNCE_MS` (20 000), `SLACK_HISTORY_REQUESTS_PER_MINUTE`, `SLACK_THREAD_LOOKBACK_DAYS` (7), `SLACK_FULL_RESYNC_HOURS` (168), `NOTION_FULL_RESYNC_HOURS` (24), `NOTION_REREAD_DAYS` (7), `CONNECTOR_SYNC_BUDGET_MS` (200 000), `CONNECTOR_MAX_FILE_BYTES` (10 MB).

**Other areas**: retrieval must enforce `aclMode = restricted` using `DocumentAccess` (`external_user`/`slack` via `ExternalIdentity`, and `email`); freshness should score from chunk `source_updated_at` (now per message); a shared `lib/extract-text.ts` (CON-16) should replace the extractor in `slack-notion-files.ts`; channel renames update titles only at the next weekly pass.
