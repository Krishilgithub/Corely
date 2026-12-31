# 50 · Connectors in the Sources UI, disconnect clean-up, pickers, big Drives, Gmail push

Wave 4, agent W4A. The Wave 3b connectors worked end to end but the Sources UI, the disconnect route,
freshness, project linking and two Google gaps still only knew the Wave 2 tools.

## What we built

- **One list of connectors.** `CONNECTOR_TYPES` in [catalog.ts](../app/dashboard/sources/components/catalog.ts)
  drives `SYNCABLE_TYPES`/`isSyncable` and `sourceTypeLabel` ([source-utils.ts](../app/dashboard/sources/components/source-utils.ts)),
  the "first sync started" toast ([SourcesMain.tsx](../app/dashboard/sources/components/SourcesMain.tsx): every catalog
  connector's callback queues it) and the Profile → Connected accounts names (`providerDisplayName`, plus account names
  google / microsoft → "Microsoft 365" / atlassian). [catalog.test.ts](../app/dashboard/sources/components/catalog.test.ts)
  fails if the catalog and `lib/jobs/connectors.ts` disagree.
- **OAuth errors:** `admin_consent_required` (Microsoft: asks for the Microsoft 365 admin, toast button →
  `/api/sources/microsoft/admin-consent?product=<product>`), `no_site` (Atlassian), `connect_failed`, and readable names
  for the `atlassian`/`microsoft` providers. `scope_denied` no longer mentions Google for every tool. The Add-a-source
  dialog shows extra connect links: "Connect a sandbox org" (Salesforce, `?environment=sandbox`) and "Approve for my
  organization" (Teams admin consent).
- **Disconnect clean-up** ([cleanup.ts](../app/api/sources/[sourceId]/cleanup.ts)): Drive channel, Gmail watch, GitHub
  hooks, Graph subscriptions (all four Microsoft types), Jira dynamic webhooks, Zendesk trigger + webhooks (new
  `removeZendeskWebhooks` and `ZendeskClient.delete`), Asana and Box webhooks. One 8 s budget, outcome logged and in the
  `source.delete` audit row, never blocks.
- **Private by default:** `microsoft_outlook` and `whatsapp` joined `PERSONAL_SOURCE_TYPES` (`microsoft_calendar` was
  there) in [lib/source-visibility.ts](../lib/source-visibility.ts).
- **Freshness** rates for every Wave 3b `fileType` and source type ([lib/freshness.ts](../lib/freshness.ts)); the test scans
  `modules/sources/connectors/*.ts` for `fileType:` literals so a new one without a rate fails.
- **Project scopes** `asana_project` / `jira_project` / `confluence_space` ([lib/document-scope.ts](../lib/document-scope.ts)
  `METADATA_SCOPES`, `metadataScopeCondition`, `LINKABLE_SCOPE_TYPES`): read from `metadata.projectGids` / `projectId` /
  `spaceId`, named after the overview document. Listed by GET `/api/sources/:id/scopes`, matched in
  `lib/project-matching.ts`, accepted by POST `/api/projects/:id/links`, labelled in the link modal.
- **Learning paused:** badge on cards, phone rows and the settings dialog when `config.memoryExtraction === "off"`; a
  "Learn from this source" switch (sources it can manage) saved through POST `/config { memoryExtraction: "on"|"off" }`,
  same key as `lib/memory/admin.ts`, audited as `memory.extraction_stop/resume` too.
- **Pickers:** SharePoint sites for OneDrive (`config.siteIds/siteNames`, GET `/api/sources/:id/sites[?q=]`, followed sites
  first + Graph site search) and Google calendars (`config.calendarIds/calendarNames`, GET `/api/sources/:id/calendars`,
  `listCalendars` in google-calendar.ts). The dialog's scope tab is now table-driven (`SCOPE` in SourceSettingsDialog).
- **Large first Drive sync** ([google-drive.ts](../modules/sources/connectors/google-drive.ts)): time budget
  (`CONNECTOR_SYNC_BUDGET_MS`, default 200 s), position saved in `syncCursor.fullListing`, `google.drive_continue` job
  ([lib/jobs/register/google.ts](../lib/jobs/register/google.ts)) queues the next run a minute later.
- **Gmail push** ([gmail-push.ts](../modules/sources/connectors/gmail-push.ts), [webhook](../app/api/webhooks/gmail/route.ts)):
  `users.watch` on `GMAIL_PUBSUB_TOPIC` after each sync, `google.gmail_watch_renew` job, `users.stop` on disconnect,
  `verifyGmailPushWebhook` checks the Pub/Sub OIDC token, then a debounced hinted sync per watching source.
- **Microsoft group members** ([microsoft-acl.ts](../modules/sources/connectors/microsoft-acl.ts)): with
  `MICROSOFT_EXPAND_GROUPS=true` OneDrive writes each Entra group's transitive members to `external_group_members`
  (provider `microsoft`, Entra object ids as `external_user` + emails as `email`) once per run.

## Decisions

- **Derive, don't list.** The UI's syncable set, labels and first-sync toast all come from the catalog; a test pins the
  catalog to the job registry. Importing `lib/jobs/connectors.ts` into client code was rejected: its dynamic imports would
  drag connector code into the bundle.
- **Scopes from metadata keys instead of rewriting connectors.** Asana/Jira/Confluence already store the project/space on
  every document; matching on those keys (as text, so a numeric id from an older API still matches) needs no resync.
- **Drive resume re-reads the interrupted page.** The checkpoint is the token of the page being processed; files already
  done on it are unchanged (same `modifiedTime`) so the repeat costs a lookup, not a download. Only the run that finishes
  the listing purges, using the first run's `SyncRun.startedAt` (documents' `lastSeenAt` is the run start); unknown start →
  no purge. Any error (not just the budget) saves the position, so a retry doesn't start over. A scope change drops it.
- **Gmail hints don't skip work.** Source-sync dedupe keeps the first job's payload, so a later notification's historyId can
  be lost; the hinted run always reads `history.list` from the stored cursor.
- **Gmail `users.stop` is skipped while another source watches the same mailbox** (one watch per mailbox and app).
- **Group members in the table, not on each document.** With a store, documents keep only the `external_group` principal so
  removing someone from the Entra group takes effect at the next sync without re-reading every file. If writing the table
  fails, the run falls back to listing members on the documents (never narrower than before).
- **Learning switch saves immediately** (separate from Save), because it doesn't need a sync and people expect a switch to act.
- HubSpot `config.accessMode` UI was skipped: the connector only applies it when records change, so a switch would look
  broken until a full resync; it needs a cursor reset first.

## Gotchas

- Prisma raw SQL with a jsonb key as a parameter (`metadata->${key}`) is ambiguous (`->` has text and int forms): cast it,
  `${key}::text`.
- Zendesk won't delete a webhook a trigger still uses: delete the trigger first.
- `googleCall` retries 5xx, so a failing test helper must use a non-retried status (400).
- In the Drive budget test, concurrency means several files pass the deadline check before any finishes; count file
  starts (the document lookup is synchronous at call time) rather than finished upserts.

## How to test it

```
npx vitest run app/dashboard/sources lib/freshness.test.ts lib/source-visibility.test.ts lib/jobs/register/google.test.ts \
  "app/api/sources/[sourceId]/cleanup.test.ts" "app/api/sources/[sourceId]/pickers.test.ts" app/api/webhooks/gmail \
  modules/sources/connectors/{google-drive,gmail-push,microsoft-acl,zendesk-cleanup}.test.ts
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run "app/api/sources/[sourceId]/settings.test.ts" app/api/sources/sources-config.test.ts
```
By hand: /dashboard/sources → a card's "Who can see it" → switch "Learn from this source" off → the card shows "Learning
paused". Add source → search "teams" / "sales" for the admin-approval and sandbox links.

## Still open

- **Owner, Gmail push:** create a Pub/Sub topic, grant `gmail-api-push@system.gserviceaccount.com` the Publisher role on
  it, create a push subscription to `https://noviant.krishilagrawal.dev/api/webhooks/gmail` with authentication on (a
  service account with no other rights; audience left as the endpoint URL). Set `GMAIL_PUBSUB_TOPIC`
  (`projects/<project>/topics/<topic>`), `GMAIL_PUBSUB_SERVICE_ACCOUNT` (that service account's email), optionally
  `GMAIL_PUBSUB_AUDIENCE`. Without them push stays off and the schedule syncs Gmail.
- **Owner, Microsoft groups:** `MICROSOFT_EXPAND_GROUPS=true` needs `GroupMember.Read.All` (admin consent); existing
  OneDrive connections must reconnect. Matching the rows in retrieval is W4B's `lib/document-access.ts`.
- `CONNECTOR_SYNC_BUDGET_MS` (optional, default 200000) now also applies to Drive.
- Slack user groups are not read by the Slack connector, so nothing fills `external_group_members` for Slack yet.
- HubSpot access-mode setting (see Decisions).
- `learning/README.md` needs a row for this note.
