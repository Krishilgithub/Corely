# 20 · Google connectors: Drive, Gmail, Calendar (Wave 2, B1)

## What we built

- **One Google layer** for all three connectors: [`google-auth.ts`](../modules/sources/connectors/google-auth.ts)
  (OAuth client, authorised client per source with refreshed tokens saved back encrypted, retry policy,
  `GoogleReconnectError` → "Reconnect Google: …", ExternalIdentity upsert, `mergeSyncCursor`) and
  [`google-oauth.ts`](../modules/sources/connectors/google-oauth.ts) + [`google-connectors.ts`](../modules/sources/connectors/google-connectors.ts)
  (shared connect/callback flow; the six route files are three lines each).
- **Shared file parsers** in [`modules/sources/parsers`](../modules/sources/parsers/index.ts): PDF (pdf-parse v2),
  .docx (mammoth), .xlsx (exceljs, every sheet), .pptx (slide + notes XML via jszip), text/Markdown/CSV/JSON,
  with a byte limit (`INGEST_MAX_FILE_BYTES`, 25 MB) and a 2M-character cap.
- **Drive** ([`google-drive.ts`](../modules/sources/connectors/google-drive.ts)): full listing of My Drive +
  shared-with-me (`corpora=user`) and every Shared Drive (`corpora=drive`), or a paginated walk of the chosen
  folders; Docs/Slides exported as text, Sheets as .xlsx; incremental via the Changes API with
  `syncCursor.pageToken`; ACLs from file permissions; `changes.watch` push channel kept alive by the
  `google.drive_watch_renew` job ([`lib/jobs/register/google.ts`](../lib/jobs/register/google.ts)).
- **Gmail** ([`gmail.ts`](../modules/sources/connectors/gmail.ts)): all threads in the lookback window
  (no cap), `history.list` incremental from `syncCursor.historyId` with full-resync fallback on 404,
  attachments as their own documents (`<threadId>/att/<messageId>/<partId>`), everything restricted to the mailbox.
- **Google Calendar** ([`google-calendar.ts`](../modules/sources/connectors/google-calendar.ts), new):
  events from 90 days back to 180 days ahead, `syncToken` incremental, cancelled events deleted,
  access = organizer + attendees + connected account. Added to the Sources catalog (category "Calendar").
- **Drive webhook** ([`app/api/webhooks/drive/route.ts`](../app/api/webhooks/drive/route.ts)) checks channel id,
  per-source token (constant time) and resource id, then queues a debounced, hinted `source.sync`.

## Decisions

- **Channel token lives in `Source.syncCursor.driveChannel`, not `Source.config`.** The brief said config,
  but `config` is returned to the browser by `/api/sources/[id]/config`; the cursor is server-only, and the
  Wave 1 webhook + `readDriveChannel` already read it there.
- **Full sync triggers:** no cursor, folder scope changed (`scopeKey`), Gmail lookback/filter changed,
  a folder moved/trashed in a scoped Drive, a lost Shared Drive, a rejected token/historyId, and periodic
  reconciliation (Drive and Gmail weekly, Calendar daily because its window slides). Only full runs purge.
- **Drive listing is `corpora=user` + one `corpora=drive` per Shared Drive**, not `allDrives`: `allDrives`
  can return `incompleteSearch`, and we never purge after an incomplete listing.
- **Unchanged files are not downloaded:** same `modifiedTime` as the stored document → reuse stored text, so
  permission-only changes and weekly full runs only re-read ACLs. Gmail attachments are immutable: same idea.
- **Download failures keep the old copy:** the stored text is re-upserted (so `purgeUnseen` keeps it) and the id
  goes into `syncCursor.retry`; documents whose embedding failed are retried on incremental runs too.
- **ACLs are never wider than proven.** `anyone`/anyone-with-link → `public`; users → `email`; Google Groups →
  `external_group` (provider google); domain shares → `domain`; owners + connected account always added. If
  permissions can't be read (reader on someone else's file), only owners + connected account.
- **First Drive sync waits 10 minutes** (`DRIVE_FIRST_SYNC_DELAY_MS`) so the folder picker shown after connect
  can be used; saving the scope calls the sync route, which pulls the same deduped job forward.
- **ExternalIdentity** (provider `google`, Google account id from userinfo, email) is created on connect but
  never reassigned if another Noviant user already owns that Google id.
- Renewal job reschedules itself with `RescheduleJobError` (one long-lived job per source, deduped).

## Gotchas

- A 401 from `changes.watch` means "domain not verified for push", not a bad token: `isGoogleAuthError`
  excludes `push.*` reasons, otherwise the failure was silently treated as "Reconnect Google".
- Google signals some rate limits as **403** + `rateLimitExceeded`/`userRateLimitExceeded`; those are retried.
- Sheets CSV export only returns the first tab — export .xlsx instead. Export caps at 10 MB
  (`exportSizeLimitExceeded` → skipped with a reason).
- Gmail `attachmentId` changes between fetches: use `partId` for stable ids. Text attachments were
  previously merged into the body; named parts are now excluded from the body.
- `events.list` forbids `timeMin/timeMax` with `syncToken`; the window is enforced client-side on incremental runs.
- pdf-parse v2 works in plain Node; the DOM stubs + explicit worker path are kept for bundled serverless runtimes.

## How to test it

```
npx vitest run modules/sources/parsers modules/sources/connectors/google-*.test.ts \
  modules/sources/connectors/gmail*.test.ts
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run app/api/webhooks
```
Manual: connect each Google source on /dashboard/sources; watch the Sync history (skip reasons appear as the run
note); edit a Doc and see a webhook-triggered run within ~30 s once push is live.

## Still open

- **Owner (Google Cloud console):** enable Drive, Gmail, Google Calendar APIs (+ People/OAuth2 userinfo is built in);
  OAuth consent screen scopes `drive.readonly`, `gmail.readonly`, `calendar.readonly`, `userinfo.email`,
  `userinfo.profile` (Gmail/Drive are restricted scopes: Google verification + CASA assessment for public use,
  or keep the app "Internal" to a Workspace org). Authorised redirect URIs:
  `https://noviant.krishilagrawal.dev/api/sources/google-drive/callback`, `…/gmail/callback`,
  `…/google-calendar/callback`. Push: verify `noviant.krishilagrawal.dev` in Search Console with the same Google
  account, then add it under APIs & Services → Domain verification. Env: `GOOGLE_CLIENT_ID`,
  `GOOGLE_CLIENT_SECRET` (optional `GMAIL_CLIENT_ID/SECRET`, `GOOGLE_DRIVE_PUSH=false`, `INGEST_MAX_FILE_BYTES`,
  `GMAIL_LOOKBACK_DAYS`, `GMAIL_MAX_ATTACHMENT_BYTES`).
- Retrieval must honour `aclMode`/`DocumentAccess` (incl. `external_group` → Google Groups membership, which
  needs the Admin Directory API) — other area.
- Very large Drives may exceed one serverless invocation (300 s); the Docker worker has no limit. Resumable
  full listings would need a listing cursor across runs.
- Gmail push (Pub/Sub `users.watch`) is not set up; Gmail relies on the schedule + history.list.
- Calendar UI to pick extra calendars (`config.calendarIds` already supported).
