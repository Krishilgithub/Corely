# 44 · Asana, Dropbox and Box connectors

Wave 3b, agent D5. Closes CON-19 for Asana, Dropbox and Box (with their CON-02 ACLs, CON-05/06 incremental sync and deletions, CON-10 token refresh, CON-16 parsers).

## What we built

- **Shared plumbing** ([`asana-dropbox-box-oauth.ts`](../modules/sources/connectors/asana-dropbox-box-oauth.ts)): token exchange/refresh for all three, an authorized REST client (`withRetry` on 429/5xx with Retry-After, one refresh on 401, `ProviderReconnectError` → "Reconnect X from Sources"), atomic `jsonb` config writes (`setSourceConfigEntry`, `mergeSourceConfig`), the time budget (`syncDeadline`) and `SkipLog` (same skip summary as Drive). [`asana-dropbox-box-connect.ts`](../modules/sources/connectors/asana-dropbox-box-connect.ts) is the end of every callback: find this person's source for that account (reconnect updates in place) or `assertWithinLimit("sources")` + create, audit, `enqueueSourceSync("connect")`, plus `recordExternalIdentity`.
- **Asana** ([`asana.ts`](../modules/sources/connectors/asana.ts)): projects, status updates, tasks (name, notes, assignee, due/start, section, custom fields, tags, completion, subtasks, every comment), and the person's own tasks in no project. Per project the Events API says what changed; a 412 (missing/expired sync token) re-lists the project with `modified_since` and compares task ids to find deletions. Daily reconcile re-lists every project. Webhooks: [`asana-webhooks.ts`](../modules/sources/connectors/asana-webhooks.ts) + [`app/api/webhooks/asana`](../app/api/webhooks/asana/route.ts). Actions in [`lib/actions/providers/asana.ts`](../lib/actions/providers/asana.ts): `asana.create_task`, `asana.add_comment`, `asana.complete_task` (all external, approval required).
- **Dropbox** ([`dropbox.ts`](../modules/sources/connectors/dropbox.ts)): `files/list_folder` (recursive) + `list_folder/continue`; team space via `Dropbox-API-Path-Root` = the team root namespace; text through `modules/sources/parsers`. Webhooks: [`dropbox-webhooks.ts`](../modules/sources/connectors/dropbox-webhooks.ts) + [`app/api/webhooks/dropbox`](../app/api/webhooks/dropbox/route.ts).
- **Box** ([`box.ts`](../modules/sources/connectors/box.ts)): resumable folder walk, then the `changes` events stream from `stream_position`; parsers for PDF/Office/text, Box's `extracted_text` representation for doc/rtf/odt/pages/…; webhooks v2 per top-level folder: [`box-webhooks.ts`](../modules/sources/connectors/box-webhooks.ts) + [`app/api/webhooks/box`](../app/api/webhooks/box/route.ts).
- **Routes**: `app/api/sources/{asana,dropbox,box}/{connect,callback}`. **Jobs**: [`lib/jobs/register/work-files.ts`](../lib/jobs/register/work-files.ts) `work-files.continue_sync` (a run that hits its budget continues a minute later). **Catalog**: [`catalog/work-files.ts`](../app/dashboard/sources/components/catalog/work-files.ts).

### Access mapping (what each document's `access` mirrors)

| Tool | Situation | Access |
|---|---|---|
| Asana | project `public_to_workspace` (or legacy `public: true`) | `source` |
| Asana | project `private_to_team` | `restricted`: project members + team members (`external_user`/asana gid + email) |
| Asana | project `private` | `restricted`: project members |
| Asana | task in several projects | `source` if any is, else union of members |
| Asana | task in no project | `restricted`: assignee + followers |
| Dropbox | public shared link on the file or a parent folder | `public` |
| Dropbox | team-only link, or a shared folder whose members include the team-wide group | `source` |
| Dropbox | file in a shared folder | `restricted`: folder members (users by email + account id, invitees by email, groups `external_group`) + owner |
| Dropbox | file shared on its own (`has_explicit_shared_members`) | `list_file_members` with inherited members |
| Dropbox | anything else | `restricted`: the connecting account |
| Box | `open` link on the file or any ancestor folder | `public` |
| Box | otherwise | `restricted`: connecting person + owner + accepted collaborators of the file and every ancestor (users by login email + Box id, groups `external_group`) |
| Box | `company` link | adds a `domain` principal for the enterprise's email domain (never for free-mail domains) |

Groups are emitted as `external_group` (they only match once Noviant stores group membership, see 23-document-acl.md); a member list we may not read falls back to the owner only (never wider).

## Decisions

- **One shared OAuth client, three providers.** All three use form-encoded token requests with client id/secret, so one `requestToken`/`refreshSourceToken` covers them; the provider config is a constant. Box refresh tokens are single use: an `invalid_grant` after another worker rotated first re-reads the row and uses the winner's token instead of failing.
- **Asana: events first, listings only on 412/reconcile.** A sync token is always taken before a listing so changes during the listing are seen next run. `modified_since` keeps 412 re-lists cheap; deletions come from comparing a gid-only listing with our documents and re-fetching each missing task (404 → delete; moved to another indexed project → updated). Subtasks are part of their parent's text (they are not in project listings).
- **Asana webhook handshake is one-time-token gated.** Anyone can POST a fake `X-Hook-Secret`; we only accept a handshake whose URL token matches the sha256 we stored seconds before calling `POST /webhooks` (10 min TTL, cleared on use). Secret stored encrypted under `hookSecret` (stripped by `publicSourceConfig`).
- **Dropbox/Box full listings span runs**, so `purgeUnseen` (one run) can't be used. The listing records the start of the run that began it; when it ends, documents with `lastSeenAt` older than that are deleted. Unchanged files (same `rev` / `sha1`) are re-upserted from stored text (no download), which marks them seen and refreshes ACLs.
- **Dropbox deletions are path-based** (deleted entries carry no id), applied after the page's files and never to a file the page just wrote, so a move (delete old path + add new path, same id) keeps the document and doesn't re-download.
- **Box webhooks per top-level folder** (Box refuses folder "0"); the address carries `?source=` and the route also requires the delivery's `webhook.id` to be one this source created, because Box signs with app-wide keys.
- **Weekly full re-list** (Dropbox, Box) and daily reconcile (Asana) refresh ACLs that change without content changes (sharing a folder, adding a collaborator).
- Dropbox notifications carry only account ids, so a webhook queues a plain incremental sync (debounced 15 s).

## Gotchas

- Asana's first `/events` call (no sync token) answers **412** with the token in the body; so does an expired one. Treat both as "re-list".
- Asana granular OAuth scopes don't cover the Events API, webhooks, status updates or story writes; the app must use "Full permissions" (`scope=default`).
- `Dropbox-API-Arg` must be ASCII: non-ASCII characters are escaped as `\uXXXX` (`dropboxApiArg`).
- Dropbox `list_folder/continue` answers 409 `reset` when the cursor is invalid; everything else 409 is endpoint-specific (`rpcOr409`).
- Box `/files/:id/content` redirects to `dl.boxcloud.com`; fetch follows it. Box's representation URL template contains `{+asset_path}` (replace with "").
- The `config -> $1` jsonb operator needs `$1::text` casts in raw SQL, or Postgres can't pick between the text and integer overloads.

## How to test it

```
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run modules/sources/connectors/asana*.test.ts modules/sources/connectors/dropbox*.test.ts \
  modules/sources/connectors/box*.test.ts lib/actions/providers/asana.test.ts
```

Covers: Asana first sync/events/412 resync/project removal/ACL changes/hints/time budget; Dropbox paging, team root header, ACL mapping, deletions/moves, reset, resumable listing; Box token rotation, walk + events, folder trash, stream expiry, representations; all three webhooks' handshake/signatures/routes; Asana action payloads and error mapping.

Manually: set the env vars below, connect from Sources → Add a source, watch the first sync in the source's run history.

## Still open (needs the owner)

**Asana** — https://app.asana.com/0/my-apps → Create new app.
- OAuth → Redirect URL: `https://noviant.krishilagrawal.dev/api/sources/asana/callback`.
- Permission scopes: **Full permissions** (connect asks for `default`; override with `ASANA_OAUTH_SCOPES`). Distribution: any workspace.
- Env: `ASANA_CLIENT_ID`, `ASANA_CLIENT_SECRET`. Webhooks need no console setup (created per project by the sync; `ASANA_WEBHOOKS=false` turns them off).

**Dropbox** — https://www.dropbox.com/developers/apps → Create app → Scoped access → Full Dropbox.
- Permissions tab: `account_info.read`, `files.metadata.read`, `files.content.read`, `sharing.read` (then Submit).
- Settings → OAuth 2 Redirect URI: `https://noviant.krishilagrawal.dev/api/sources/dropbox/callback`. Webhook URI: `https://noviant.krishilagrawal.dev/api/webhooks/dropbox` (add after deploying; Dropbox checks it with a GET challenge).
- Env: `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET` (also the webhook signing secret). Apply for production before 500 linked users. Business teams may need an admin to allow the app.

**Box** — https://app.box.com/developers/console → Create Platform App → Custom App → User Authentication (OAuth 2.0).
- Configuration → Redirect URI: `https://noviant.krishilagrawal.dev/api/sources/box/callback`; Application scopes: **Read all files and folders stored in Box** and **Manage webhooks**.
- Webhooks → Manage signature keys → generate both → `BOX_WEBHOOK_PRIMARY_KEY`, `BOX_WEBHOOK_SECONDARY_KEY` (`BOX_WEBHOOKS=false` turns them off).
- Env: `BOX_CLIENT_ID`, `BOX_CLIENT_SECRET`. Enterprises that block unpublished apps must enable it in Admin Console → Apps → Custom Apps Manager.

**Other areas**: the Dropbox GET challenge route needs a `PUBLIC_ROUTES` entry in `app/api/route-auth.test.ts`; `app/api/sources/[sourceId]/route.ts` should call `removeAsanaWebhooks` / `removeBoxWebhooks` on disconnect; the Sources UI (`source-utils.ts` `SYNCABLE_TYPES`/labels, `SourcesMain.tsx` `FIRST_SYNC_ON_CONNECT`, `ConnectedAccounts.tsx`) and `lib/freshness.ts` (`asana_task`, `asana_project`, `asana_status_update`) don't know the new types yet; `lib/document-scope.ts` has no `asana_project` scope type, so Asana documents can't be linked to Noviant projects by scope yet. Sharing changes on unchanged Dropbox/Box files apply at the next weekly full re-list (or a Box folder event).
