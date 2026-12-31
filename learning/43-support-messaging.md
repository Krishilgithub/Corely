# 43 · WhatsApp Business, Zendesk and Intercom (Wave 3b, D4)

## What we built

Three connectors on the shared pipeline (CON-19), with live updates, write actions and catalog entries.

- **WhatsApp Business (Cloud API)**: [`whatsapp.ts`](../modules/sources/connectors/whatsapp.ts) (sync + connect),
  [`whatsapp-api.ts`](../modules/sources/connectors/whatsapp-api.ts) (Graph calls),
  [`whatsapp-messages.ts`](../modules/sources/connectors/whatsapp-messages.ts) (parsing, per-contact-per-day grouping, chunks),
  [`whatsapp-webhooks.ts`](../modules/sources/connectors/whatsapp-webhooks.ts) (signature, GET challenge, inbox).
  Connect: [`/api/sources/whatsapp/connect`](../app/api/sources/whatsapp/connect/route.ts) (page + manual form POST, Embedded
  Signup start) and [`/callback`](../app/api/sources/whatsapp/callback/route.ts) (Embedded Signup). Webhooks:
  [`/api/webhooks/whatsapp/<sourceId>`](../app/api/webhooks/whatsapp/[sourceId]/route.ts) (per source) and
  [`/api/webhooks/whatsapp`](../app/api/webhooks/whatsapp/route.ts) (app level). Action `whatsapp.send_template_message`.
- **Zendesk**: [`zendesk.ts`](../modules/sources/connectors/zendesk.ts), [`zendesk-client.ts`](../modules/sources/connectors/zendesk-client.ts),
  [`zendesk-webhooks.ts`](../modules/sources/connectors/zendesk-webhooks.ts); connect/callback under `app/api/sources/zendesk`,
  webhook [`/api/webhooks/zendesk?source=<id>`](../app/api/webhooks/zendesk/route.ts). Actions `zendesk.add_comment`,
  `zendesk.create_ticket`, `zendesk.update_status`.
- **Intercom**: [`intercom.ts`](../modules/sources/connectors/intercom.ts), [`intercom-client.ts`](../modules/sources/connectors/intercom-client.ts),
  [`intercom-webhooks.ts`](../modules/sources/connectors/intercom-webhooks.ts); connect/callback under `app/api/sources/intercom`,
  webhook [`/api/webhooks/intercom`](../app/api/webhooks/intercom/route.ts). Actions `intercom.reply_to_conversation`,
  `intercom.create_note`.
- Shared: [`zendesk-intercom-common.ts`](../modules/sources/connectors/zendesk-intercom-common.ts) (HTML → text, per-message
  chunks, budgets, ExternalIdentity), [`whatsapp-connect-page.ts`](../modules/sources/connectors/whatsapp-connect-page.ts)
  (server-rendered connect pages), continuation job in [`lib/jobs/register/support-messaging.ts`](../lib/jobs/register/support-messaging.ts).

## Decisions

- **WhatsApp has no history API**, so ingestion starts at connection. The UI copy says so (catalog description and the
  connect page). Webhooks append messages to `Source.syncCursor.inbox` with ONE atomic `UPDATE … jsonb_set(… || $new)`, then
  queue a `source.sync` 10 s later. We did not use the GitHub/Linear "hint in the job payload" pattern: a hint is dropped
  when a sync is already running, which is fine when the provider can be re-listed but loses WhatsApp messages forever.
  The sync drains the inbox, removes processed ids atomically, and schedules a continuation if more arrived meanwhile.
  The inbox is capped at 5 000; when full the webhook answers 503 so Meta retries (for days) instead of us dropping.
- **One document per contact per day** (`whatsapp-<phone id>-<wa id>-<YYYY-MM-DD>`, day in `config.timezone`, default UTC),
  one chunk per message with its own timestamp. New messages are merged with the day's stored chunks (read back from
  `document_chunks`, keyed by `metadata.waMessageId`), so webhook retries are idempotent. A failed embedding keeps the
  messages in the inbox for the next run.
- **Media**: documents (PDF/Office/text/CSV) ≤ `WHATSAPP_MAX_MEDIA_BYTES` (5 MB) are downloaded (Meta CDN hosts only) and
  parsed with the shared parser; images/audio/video stay placeholders with their captions.
- **Per-source webhook**: connecting calls `POST /{waba}/subscribed_apps` with `override_callback_uri` =
  `/api/webhooks/whatsapp/<sourceId>` and a random per-source `verify_token` (encrypted in config). Meta verifies it with a
  GET during that call, so the source is saved first. If the override is refused we subscribe without it (app-level URL
  routes by phone number id) and, for manual connects, show the callback URL + verify token once with setup steps.
- **Manual connect needs the app secret**: a customer's System User token belongs to *their* Meta app, which signs
  deliveries with *its* secret. We send `appsecret_proof` on every Graph call, which also proves the secret matches the token.
- **Connect pages are served by the connect routes** (the catalog links to `connectPath` with a full navigation and there is
  no in-app form for providers). They continue with `<meta refresh>` + a link instead of a 302 because the site CSP has
  `form-action 'self'`, which browsers apply to redirects after a form submission. The manual form's CSRF token is a
  single-use OAuth state bound to the user, workspace and `mode: "manual"`.
- **Zendesk**: cursor-based incremental export (`after_cursor` saved per page; first run `SUPPORT_BACKFILL_DAYS`, 365);
  deleted tickets arrive with status `deleted`. Articles via the Help Center incremental endpoint plus a daily reconcile
  that confirms each missing article with a direct GET (the list can omit drafts). Webhooks are created through the API on
  the first sync (needs a Zendesk admin): one webhook + trigger for tickets, one subscribed to article events (a webhook
  can't do both). Their signing secrets are stored encrypted; the URL's `?source=` only selects which secrets to try.
- **Intercom**: `POST /conversations/search` with `updated_at > since`, resumable by `starting_after`; changed conversations
  read in full with `display_as=plaintext`; every part is its own chunk. Deletions: `conversation.deleted` webhook, plus a
  daily reconcile that looks stored ids up with `id IN [...]` (50 per call) instead of re-listing everything. Companies
  are summarised once a day (`POST /companies/list`); individual contacts are not indexed (only as the conversation's
  customer line) to keep volume sane. Region (US/EU/AU host) is discovered with `/me` and stored; only those hosts are used.
- **Actions act as the person**: each action uses the actor's own source (Zendesk OAuth = that agent; Intercom `admin_id`
  from that person's connection; WhatsApp = their number). Zendesk comments default to *internal*, Intercom replies to
  *note*, so a reply to a customer is always an explicit choice. WhatsApp sends **approved templates only** (status
  `APPROVED` checked first) because free-form messages are only allowed within 24 h of the customer's last message;
  templates with media headers, header variables or dynamic buttons are refused with a clear message. The sent message is
  appended to the inbox so it appears in the contact's day document.

### Access mapping (CON-02)

| Content | Access |
|---|---|
| WhatsApp chats | `source`; the source is created with `config.permissions = "private"` (owner only) and can be shared from source settings |
| Zendesk public replies (one doc per ticket) | `source` |
| Zendesk internal notes (`<ticket>-internal` doc) | `restricted` to active agents/admins: `external_user` zendesk id + email (connecting user always included) |
| Zendesk articles | `source`; `restricted` to agents when draft or every user segment is staff-only (unknown segment → staff) |
| Intercom conversation replies | `source` |
| Intercom notes (`<conversation>-notes` doc) | `restricted` to teammates (`/admins`: intercom id + email) |
| Intercom draft articles | `restricted` to teammates; published articles and company summaries `source` |

When the agent/teammate list changes (fingerprint in the cursor), every restricted document of the source gets the new list.

## Gotchas

- Zendesk incremental export is limited to 10 requests/minute; webhook syncs are debounced 30 s, and `withRetry` honours
  `Retry-After`. Help Center may be off → 404/403 → articles disabled in the cursor.
- Intercom tokens never expire but are per region; calling the US host with an EU token returns 401 (hence discovery).
- `z.coerce.boolean()` turns `"false"` into `true`; visibility choices are enums (`internal`/`public`, `note`/`comment`).
- Interstitial pages: `&` in the meta-refresh URL must be HTML-escaped (`escapeHtml`), and the test un-escapes it.
- Meta media URLs need the bearer token and expire; downloads happen in the sync, right after the webhook.

## How to test it

```
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run modules/sources/connectors/{whatsapp,zendesk,intercom}.test.ts lib/actions/providers/support-messaging.test.ts app/api/sources/whatsapp
```

Covers: all three signature checks (and WhatsApp's GET challenge), stale/foreign deliveries, inbox → per-day documents
with per-message chunks and merging, media download, embedding failure retention, Zendesk cursor + deletions + internal
note restriction + webhook hints, Intercom search cursor + reconcile deletions + notes restriction + webhook deletes, the
manual connect form (CSRF state, validation, Graph validation, private source), Zendesk subdomain prompt, and every action's
validation and exact payloads. Manually: Sources → Add a source → WhatsApp Business / Zendesk / Intercom.

## Still open (needs the owner)

**Env vars**: `WHATSAPP_APP_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`
(random string), optional `WHATSAPP_GRAPH_VERSION` (default `v23.0`), `WHATSAPP_MAX_MEDIA_BYTES`; `ZENDESK_CLIENT_ID`,
`ZENDESK_CLIENT_SECRET`; `INTERCOM_CLIENT_ID`, `INTERCOM_CLIENT_SECRET`; optional `SUPPORT_BACKFILL_DAYS` (365).
The manual WhatsApp form works with none of the WhatsApp vars set (Embedded Signup is hidden until all three are set).

**Meta app (WhatsApp)** at developers.facebook.com:
1. Create app → type *Business* → add the *WhatsApp* product. App settings → Basic: App domain `noviant.krishilagrawal.dev`,
   privacy policy URL; copy App ID / App secret into `WHATSAPP_APP_ID` / `WHATSAPP_APP_SECRET`.
2. Add *Facebook Login for Business* → Settings → Valid OAuth Redirect URIs:
   `https://noviant.krishilagrawal.dev/api/sources/whatsapp/callback`. Configurations → Create → login variation
   *WhatsApp Embedded Signup*, access token *System-user token* (never expires), assets *WhatsApp accounts*, permissions
   `whatsapp_business_management`, `whatsapp_business_messaging` → copy the configuration ID into
   `WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID`.
3. WhatsApp → Configuration → Webhook: Callback URL `https://noviant.krishilagrawal.dev/api/webhooks/whatsapp`, Verify token =
   `WHATSAPP_WEBHOOK_VERIFY_TOKEN`; subscribe to the fields `messages` and `smb_message_echoes`. (Each connected account also
   gets its own override URL `…/api/webhooks/whatsapp/<sourceId>` automatically.)
4. Business verification, Tech Provider onboarding and App Review (advanced access) for both permissions before other
   businesses can use Embedded Signup.
5. Customers using the manual form: Business Settings → Users → System users → Add (admin) → assign the app and the
   WhatsApp account (full control) → Generate token (expiry *Never*, permissions `whatsapp_business_messaging`,
   `whatsapp_business_management`); IDs from WhatsApp Manager → API Setup; app secret from their app's Basic settings.
6. Embedded Signup numbers that are not yet registered for the Cloud API (`platform_type` ≠ `CLOUD_API`) must finish
   registration (two-step PIN) in WhatsApp Manager; Noviant does not invent a PIN.

**Zendesk**: in a Zendesk account, Admin Center → Apps and integrations → APIs → OAuth Clients → Add: identifier →
`ZENDESK_CLIENT_ID`, kind *Confidential*, redirect URL `https://noviant.krishilagrawal.dev/api/sources/zendesk/callback`, secret →
`ZENDESK_CLIENT_SECRET`. Request **global OAuth client** approval from Zendesk so other accounts can connect (until then it
works only for that account). Scopes requested: `read write` (write = actions + creating the webhooks/trigger). Webhooks need
no manual setup: Noviant creates `https://noviant.krishilagrawal.dev/api/webhooks/zendesk?source=<id>` (×2) and the trigger
"Noviant: keep tickets in sync" when an admin connects; non-admins get scheduled sync only.

**Intercom**: developers.intercom.com → Your apps → New app → Authentication: *Use OAuth* on, redirect URL
`https://noviant.krishilagrawal.dev/api/sources/intercom/callback`; permissions: read admins, read and list users and
companies, read conversations, read articles, **write conversations** and **write users and companies** (actions) → Basic
information: Client ID/secret → `INTERCOM_CLIENT_ID` / `INTERCOM_CLIENT_SECRET`. Webhooks → Endpoint
`https://noviant.krishilagrawal.dev/api/webhooks/intercom`, topics `conversation.user.created`, `conversation.user.replied`,
`conversation.admin.replied`, `conversation.admin.noted`, `conversation.admin.closed`, `conversation.admin.assigned`,
`conversation.admin.snoozed`, `conversation.admin.unsnoozed`, `conversation_part.redacted`, `conversation.deleted`. Other
workspaces can install it once the app is made public / reviewed by Intercom.

**Write scopes**: all three request them at connect time; nothing connected earlier exists, so no reconnects are needed.

**Not done**: deleting a Zendesk source doesn't remove its webhooks/trigger in Zendesk (the source DELETE route isn't ours;
deliveries for a deleted source get 401 and Zendesk deactivates the webhook after repeated failures). WhatsApp is not in
`PERSONAL_SOURCE_TYPES`, so a `sources:manage` admin could re-share a WhatsApp source; it is created private.
