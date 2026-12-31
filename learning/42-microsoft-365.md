# 42 · Microsoft 365: Outlook, OneDrive/SharePoint, Teams, Outlook Calendar (CON-19)

## What we built

One Microsoft Entra app (`MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET`) and four connectors on the shared
ingestion pipeline:

| Source type | Sync | Documents | Access |
|---|---|---|---|
| `microsoft_outlook` | [microsoft-outlook.ts](../modules/sources/connectors/microsoft-outlook.ts) | one per conversation + file attachments | mailbox owner only |
| `microsoft_onedrive` | [microsoft-onedrive.ts](../modules/sources/connectors/microsoft-onedrive.ts) | one per file (OneDrive + SharePoint libraries) | the file's permissions |
| `microsoft_teams` | [microsoft-teams.ts](../modules/sources/connectors/microsoft-teams.ts) | channel thread (root + replies), chat day | team / channel / chat members |
| `microsoft_calendar` | [microsoft-calendar.ts](../modules/sources/connectors/microsoft-calendar.ts) | one per event, −90/+180 days | organizer + attendees |

- Shared plumbing: [microsoft-graph.ts](../modules/sources/connectors/microsoft-graph.ts) (scopes per product, PKCE,
  token exchange/refresh against the user's tenant, `GraphClient` with retry/Retry-After, 401 refresh, paging, delta,
  `$batch`, safe downloads, ExternalIdentity), [microsoft-acl.ts](../modules/sources/connectors/microsoft-acl.ts)
  (sharing → principals), [microsoft-subscriptions.ts](../modules/sources/connectors/microsoft-subscriptions.ts)
  (change notifications), [microsoft-oauth.ts](../modules/sources/connectors/microsoft-oauth.ts) (connect/callback).
- Routes: `GET /api/sources/microsoft/connect?product=outlook|onedrive|teams|calendar`, `GET /api/sources/microsoft/callback`
  (the one redirect URI), `GET /api/sources/microsoft/admin-consent?product=teams[&tenant=…]`,
  `POST /api/webhooks/microsoft` (Graph notifications + lifecycle; clientState check `verifyGraphWebhookClientState`).
- Actions ([lib/actions/providers/microsoft.ts](../lib/actions/providers/microsoft.ts)): `outlook.send_mail`,
  `teams.post_channel_message`, `outlook.create_event`, all `requiresApproval: true`, run as the acting person.
- Job: `microsoft.subscriptions_renew` ([lib/jobs/register/microsoft.ts](../lib/jobs/register/microsoft.ts)).
- Catalog entries in [catalog/microsoft.ts](../app/dashboard/sources/components/catalog/microsoft.ts); the
  "Microsoft 365" roadmap card disappears by itself.

## Decisions

- **One app, one redirect URI, product in the server-side state.** The callback peeks the state row's provider
  (`microsoft_<product>`) before `verifyOAuthCallback` consumes it, so errors name the right product. The PKCE verifier
  is stored encrypted in `oauth_states.data`, never in a cookie or URL. Authority `organizations` (work/school
  accounts, any tenant; override `MICROSOFT_AUTH_TENANT`); the user's `tid` from the ID token is stored as
  `config.tenantId` and every refresh goes to that tenant. Microsoft rotates refresh tokens: each refresh saves both.
- **Reconnect updates in place** (same user + same Entra object id): new scopes and tokens without a second source.
- **ExternalIdentity** = provider `microsoft`, externalId = Entra object id (what the Teams bot uses). Its email is stored
  only when it equals the Noviant login email or the ID token carries `xms_edov` (domain owner verified). A
  multi-tenant app must not trust `mail`: any tenant admin can put `ceo@yourcompany.com` on a user and would
  otherwise gain that email principal ("nOAuth"). Restricted documents always also list the Entra object id, so the
  connecting person still matches.
- **Delta everywhere it exists**: mail folders (`messages/delta` with `receivedDateTime ge`), drives
  (`root/delta` with `deltashowremovedasdeleted, deltatraversepermissiongaps, deltashowsharingchanges`),
  calendarView delta, channel message delta (`lastModifiedDateTime gt`). Expired tokens (410 / resyncRequired /
  SyncStateNotFound) → full listing + `purgeUnseen`. Weekly full runs (daily for the calendar window).
- **Outlook conversations, not messages**: delta tells us which conversations changed; we re-read the conversation
  (`/me/messages?$filter=conversationId eq '…'`, sorted locally because `$orderby` + that filter is "inefficient").
  `@removed` messages are mapped back to their conversation via `metadata.message_ids` (JSON `array_contains`).
  Bodies use `uniqueBody` so quoted history isn't indexed N times. Deleted Items, Junk, Drafts, Outbox are skipped.
- **Teams like Slack**: thread per channel root, per-message chunks with timestamps; chats as per-day documents.
  Channel delta returns roots only and a new reply does not surface the root, so roots active in the last 7 days
  ("hot") are re-read every run, and notifications carry the exact thread (kept in `syncCursor.pendingResources`
  because a deduped sync job keeps its first hint).
- **ACL mapping** (documented in microsoft-acl.ts): users → Entra id + email; SharePoint site users → email from the
  claims login name; "Everyone (except external users)" claims and organization links → the account's email domain;
  anonymous links → `public`; Entra groups → expanded to members when `MICROSOFT_EXPAND_GROUPS=true` (needs
  GroupMember.Read.All, admin consent), else `external_group`; SharePoint groups → `external_group`
  (`sharepoint:<name>`). `external_group` matches nobody yet, so those files stay visible to the connecting person
  only — never wider than the tool. Unreadable permissions keep the stored access.
- **Writes never retried on ambiguous errors**: actions use `retryOn: [429, 503]` (Graph did not act). Teams text is
  HTML-escaped before posting.
- **Notifications are an optimisation**: syncs still run on the schedule. They're only created when `appUrl()` is
  https (off with `MICROSOFT_GRAPH_NOTIFICATIONS=false`). Teams subscriptions last < 1 hour, so at most
  `MICROSOFT_TEAMS_MAX_SUBSCRIPTIONS` (20) of the most active channels/chats are watched.

## Gotchas

- Graph `/content` answers 302 to a pre-authenticated SharePoint URL: we follow it ourselves with `redirect: manual`
  and **without** the bearer token; `GraphClient.url` refuses any non-graph.microsoft.com absolute URL.
- The subscription create call blocks on Graph POSTing `?validationToken=` to our webhook: the route must answer with
  the raw token as `text/plain` (not our JSON envelope) within 10 s.
- `reauthorizationRequired` lifecycle events need a PATCH even when expiry is far away: the webhook sets
  `syncCursor.subscriptionsReauthorize` and the renewal job forces a renew.
- Guest UPNs (`…#EXT#@tenant.onmicrosoft.com`) are not email addresses; `accountEmail` ignores them.
- ChannelMessage.Read.All / ChannelMember.Read.All / TeamMember.Read.All are admin-consent scopes: a non-admin sees
  AADSTS90094 and the callback redirects with `error=admin_consent_required`; syncs without them report "Ask your
  Microsoft 365 admin to approve Noviant" (chats still sync; if chats fail too the run fails with that message).

## How to test it

- `npx vitest run modules/sources/connectors/microsoft lib/actions/providers/microsoft.test.ts app/api/webhooks/microsoft`
  (mocked Graph: delta paging + deletions, permissions → principals, subscription create/renew/404 re-create,
  clientState, token refresh/rotation, invalid_grant, admin consent, thread grouping, action payloads, OAuth flow).
- DB: `TEST_DATABASE_URL=… DATABASE_URL=…/corely_test npx vitest run modules/sources/connectors/microsoft.db.test.ts`
  (JSON lookups + the webhook end to end).
- Live: register the app (below), set the env vars, Sources → Outlook → Connect, then Sync now; check Source.errorMessage.

## Still open (needs the owner)

1. **Register the Entra app** (Microsoft Entra admin center → App registrations → New):
   - Supported account types: *Accounts in any organizational directory (multitenant)*.
   - Redirect URI (Web): `https://noviant.krishilagrawal.dev/api/sources/microsoft/callback` (add
     `http://localhost:3000/api/sources/microsoft/callback` for dev if wanted).
   - Certificates & secrets → client secret → `MICROSOFT_CLIENT_SECRET`; Application (client) ID → `MICROSOFT_CLIENT_ID`.
   - API permissions → Microsoft Graph → **Delegated**: `openid`, `profile`, `email`, `offline_access`, `User.Read`,
     `Mail.Read`, `Mail.Send`, `Calendars.ReadWrite`, `Files.Read.All`, `Sites.Read.All`, `Team.ReadBasic.All`,
     `Channel.ReadBasic.All`, `Chat.Read`, `ChannelMessage.Send`, and the admin-consent ones `ChannelMessage.Read.All`,
     `ChannelMember.Read.All`, `TeamMember.Read.All` (+ `GroupMember.Read.All` only with `MICROSOFT_EXPAND_GROUPS=true`).
   - Token configuration → optional claim `xms_edov` on the ID token (lets Noviant trust verified emails).
   - Publisher verification is recommended (unverified multi-tenant apps get blocked by many tenants' consent policies).
2. **Admin consent per customer tenant** for Teams channels: their admin grants it in Entra (Enterprise applications →
   Noviant → Permissions → Grant admin consent) or via `/api/sources/microsoft/admin-consent?product=teams`.
3. **Notification URL**: `https://noviant.krishilagrawal.dev/api/webhooks/microsoft` (notification + lifecycle; nothing to
   register: subscriptions are created per source by API).
4. Env vars: `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` (required); optional `MICROSOFT_AUTH_TENANT`,
   `MICROSOFT_GRAPH_NOTIFICATIONS`, `MICROSOFT_EXPAND_GROUPS`, `MICROSOFT_MAIL_LOOKBACK_DAYS`,
   `MICROSOFT_TEAMS_LOOKBACK_DAYS`, `MICROSOFT_MAX_ATTACHMENT_BYTES`, `MICROSOFT_MAX_DRIVES`, `MICROSOFT_TEAMS_MAX_SUBSCRIPTIONS`.
5. Not built here (other owners): a SharePoint site picker (config `siteIds`, else followed sites), the
   `admin_consent_required` message in the Sources catalog, deleting Graph subscriptions on disconnect
   (`deleteGraphSubscriptions` is exported), and a group-membership store so `external_group` principals match.
