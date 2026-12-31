# Owner checklist

Everything only the owner (Krishil) can do: accounts, keys, OAuth apps, webhooks, scheduling and decisions.
The list is built from the "Still open" sections of every `learning/*.md` and a scan of every `process.env.*` in
`app/`, `lib/`, `modules/`, `scripts/` and `workers/`. No values are written here. Never paste a secret into this file
or into git.

Production URL: `https://noviant.krishilagrawal.dev`. Below, `<app>` means that URL; it is the value of
`NEXT_PUBLIC_APP_URL`. Supabase project: `gokycdqcfvczsdjsnwqr`.
What the system does is explained in [../DESIGN.md](../DESIGN.md).

---

## 0. Move to noviant.krishilagrawal.dev

The product was renamed from Corely to Noviant. The old addresses, `corely.krishilagrawal.dev` and
`corely-khaki.vercel.app`, **must stay connected to the Vercel project**: after the switch their pages redirect to the
new address, and their `/api` routes keep answering the webhooks and callbacks that are already registered. Do these in
order; nothing moves until step 4.

1. [ ] **Domain.** Vercel → the project → Settings → Domains → add `noviant.krishilagrawal.dev` (Production). In
   Cloudflare, add a CNAME named `noviant` with the target Vercel shows, set to DNS only.
2. [ ] **Redirect URIs.** In each OAuth app you use (section 3), **add** the same callback path on the new domain. Keep
   the old one next to it until step 4 is done (GitHub OAuth apps accept up to 10). If a provider allows only one,
   change it at step 4.
3. [ ] **Slack.** Add the slash command `/noviant` (section 3), and rename the app and its bot user to Noviant.
4. [ ] **Switch.** Set `NEXT_PUBLIC_APP_URL=https://noviant.krishilagrawal.dev` for Production in Vercel, then
   redeploy. Until then the app keeps using the address set there today. Everyone signs in once more, because the session cookie belongs to the old address.
5. [ ] **Email.** `EMAIL_FROM` still says what it said before. To send from the new domain, verify it in Resend first,
   then set `EMAIL_FROM` to `Noviant <no-reply@noviant.krishilagrawal.dev>`. If `EMAIL_FROM` is not set, the
   sender follows the app URL, so set it before step 4 or email stops.
6. [ ] **Contact address.** The site shows `support@krishilagrawal.dev`, which has no mailbox yet. Turn on Cloudflare
   Email Routing for `krishilagrawal.dev` and forward it to your inbox.
7. [ ] **If you use them:** Turnstile (add the new hostname to the widget), Gmail push (create a push subscription for the new
   endpoint, or set `GMAIL_PUBSUB_AUDIENCE` to the old one), Drive push (verify the new domain in Search Console),
   the Azure Bot messaging endpoint, and customers' SSO and SCIM settings (their URLs contain the domain).

---

## 1. Security first

- [ ] **Rotate `OMNI_MCP_TOKEN`.** It was stored in plain text in `.mcp.json`. That file has been deleted and ignored,
  but it is still in git history, so the token must be treated as leaked ([13](../learning/13-platform-hardening.md)).
  1. Revoke it in the Omni dashboard and issue a new one.
  2. Keep the new token only in a local, git-ignored `.mcp.json`.
  3. Optional: purge it from history with `git filter-repo --path .mcp.json --invert-paths`, then force-push.
     Everyone must re-clone afterwards.
- [ ] **Untrack `.claude/launch.json`.** It is still tracked even though `.gitignore` lists it.
  Run `git rm --cached .claude/launch.json`.
- [ ] **Move `docs/reports/` out of the repo** (and optionally out of history). It holds personal documents:
  certificates, weekly reports and a project report.
- [ ] **`JWT_SECRET` in Vercel (Production + Preview).** Use 32+ random bytes. It signs session cookies, and
  production refuses to start without it. Changing it signs everyone out.
- [ ] **Move stored tokens to `ENCRYPTION_KEYS`** ([13](../learning/13-platform-hardening.md)).
  1. Set `ENCRYPTION_KEYS=k1:<base64 32-byte key>` in Vercel and **keep `ENCRYPTION_KEY`** for now.
  2. Deploy.
  3. Run `DATABASE_URL=<prod> npx tsx scripts/rotate-encryption.ts`. This is a dry run.
  4. Run the same command with `--apply`.
  5. Remove `ENCRYPTION_KEY` from Vercel.

  Without either variable, connector tokens, MFA secrets, OIDC client secrets and webhook secrets can't be
  encrypted or decrypted. To rotate later, put a new key first (`k2:…,k1:…`), deploy, apply the script, then drop
  the old key.
- [ ] **`CRON_SECRET` in Vercel**, at least 16 characters. Without it, `/api/cron/run` answers 503 and no scheduled
  job runs. Store the same value in the Supabase Vault (section 5).
- [ ] **`DIGEST_TOKEN_SECRET`** (recommended). It signs unsubscribe links. Without it, a key derived from
  `JWT_SECRET` is used.
- [ ] **Never set `OMNI_DEV_USER_ID` in Vercel.** It is a development-only sign-in bypass. It is ignored unless
  `NODE_ENV=development`, but keep it out of every deployed environment anyway.

---

## 2. Vercel environment variables

Set these in Vercel → Project → Settings → Environment Variables. **Required** means the app, or the named feature,
doesn't work without the variable. All variables are read on the server unless they start with `NEXT_PUBLIC_`.
`NEXT_PUBLIC_*` values are compiled into the build, so **redeploy after changing one**.

### Core

| Variable | Required | What it does / what fails without it |
|---|---|---|
| `DATABASE_URL` | **Required** | Postgres with pgvector and pg_trgm. On Supabase use the pooled connection string (port 6543, `?pgbouncer=true`). Without it, nothing works. |
| `JWT_SECRET` | **Required** | Signs sessions and OAuth state. Production won't start without it. |
| `ENCRYPTION_KEYS` | **Required** (or legacy `ENCRYPTION_KEY`) | The AES-GCM keyring for stored secrets. Without it, connectors, MFA and SSO break. |
| `ENCRYPTION_KEY` | Transitional | The legacy passphrase. Keep it until `rotate-encryption.ts --apply` has run. |
| `CRON_SECRET` | **Required** | Bearer secret for `/api/cron/run`. Without it, scheduled syncs, digests, workflows, retention and billing reconcile never run. |
| `NEXT_PUBLIC_APP_URL` | Recommended | The public base URL for OAuth redirect URIs, webhooks, email links and SSO/SCIM URLs. Defaults to `https://noviant.krishilagrawal.dev`. Set it per environment (Preview, local). |
| `NEXT_PUBLIC_SUPABASE_URL` | Optional | Together with the service role key, stores exports in the Supabase bucket `exports`. Without them, exports are kept in the database up to 8 MB. |
| `SUPABASE_SERVICE_ROLE_KEY` | Optional (secret) | Server only. Bypasses RLS: never expose it to the browser. Used only for export storage. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Optional | Read by `lib/supabase.ts`. RLS has no policies, so this key can read nothing. |
| `LOG_LEVEL` | Optional | `debug` / `info` / `warn` / `error`. Default `info`. |

### AI

| Variable | Required | What it does / what fails without it |
|---|---|---|
| `ANTHROPIC_API_KEY` | **Required** | Claude, used for answers, rewrite, rerank, memory extraction, insights, summaries and bots. Without it, Ask and the bots can't answer and no memory or insights are made. |
| `ANTHROPIC_AUTH_TOKEN` | Alternative | Bearer token instead of `ANTHROPIC_API_KEY`, for example behind a gateway. |
| `OPENAI_API_KEY` | **Required** | Embeddings (`text-embedding-3-small`) for indexing, search and memory. Without it, documents aren't embedded and search falls back to keyword matching only. |
| `CORELY_RETRIEVAL_MODEL` | Optional | Model for rewrite and rerank. Default `claude-haiku-5-5`. |
| `CORELY_RERANK` | Optional | `off` skips the rerank step. |
| `CORELY_MEMORY_MODEL` / `CORELY_MEMORY_CLASSIFIER_MODEL` | Optional | Models for memory extraction and insights, and for triage. Defaults `claude-opus-5-5` / `claude-haiku-5-5`. |
| `MEMORY_MONTHLY_CAP_USD` / `INSIGHTS_MONTHLY_CAP_USD` | Optional | Monthly spending caps per feature. Defaults 25 / 10. `0` turns the feature off. |
| `STALE_KNOWLEDGE_DAYS`, `PROJECT_AI_MIN_SIMILARITY`, `PROJECT_AI_SUGGEST_SIMILARITY` | Optional | Tuning for insights and project matching. |

### Email, CAPTCHA, billing

| Variable | Required | What it does / what fails without it |
|---|---|---|
| `EMAIL_PROVIDER` | **Required** in production | `resend` (recommended), `smtp` or `log`. `log` is refused in production. Without a provider, password reset, invites, email verification codes (503) and digests don't send. |
| `RESEND_API_KEY` | With `resend` | Resend API key. |
| `EMAIL_FROM` | Recommended | The sender, for example `Noviant <no-reply@noviant.krishilagrawal.dev>`. The domain must be verified in Resend. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | With `smtp` | A generic SMTP server. |
| `EMAIL_USER`, `EMAIL_PASS` | Legacy | Gmail SMTP fallback. Prefer Resend. |
| `DIGEST_TOKEN_SECRET` | Recommended | Signs unsubscribe links. See section 1. |
| `TURNSTILE_SECRET_KEY` + `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Optional (set both) | CAPTCHA on sign-up, forgot password and sign-in after repeated failures. With one or both missing there is no CAPTCHA. Redeploy after setting them, because the CSP is built at build time. |
| `STRIPE_SECRET_KEY` | For paid plans | Without it, Checkout and the Portal fail with a clear message. |
| `STRIPE_WEBHOOK_SECRET` | For paid plans | Without it, plan changes from Stripe are never applied. |
| `STRIPE_PRICE_TEAM_MONTHLY`, `STRIPE_PRICE_TEAM_ANNUAL`, `STRIPE_PRICE_BUSINESS_MONTHLY`, `STRIPE_PRICE_BUSINESS_ANNUAL` | For paid plans | Price ids. Checkout for a plan fails without its price. |
| `STRIPE_PRICE_ENTERPRISE`, `STRIPE_PORTAL_CONFIGURATION_ID` | Optional | A custom Enterprise price, and a specific Customer Portal configuration. |
| `BILLING_ENFORCEMENT` | Optional | `off` disables plan limits. Use it only for self-hosting; unset means on. |

### Connectors (OAuth apps from section 3)

| Variable | Required for | Notes |
|---|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Drive, Gmail, Google Calendar | Without them, connecting answers "not configured on this server". |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET` | Optional | A separate OAuth client for Gmail only. Falls back to the Google client. |
| `GOOGLE_DRIVE_PUSH` | Optional | `false` turns off Drive push channels. |
| `GMAIL_PUBSUB_TOPIC`, `GMAIL_PUBSUB_SERVICE_ACCOUNT`, `GMAIL_PUBSUB_AUDIENCE` | Gmail push (optional) | Without them, Gmail syncs on the schedule only. See section 4. |
| `GMAIL_LOOKBACK_DAYS`, `GMAIL_MAX_ATTACHMENT_BYTES`, `INGEST_MAX_FILE_BYTES` | Optional | Tuning. |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` | Slack connector and bot | |
| `SLACK_SIGNING_SECRET` | Slack events, `/noviant`, buttons | Without it, Slack event, command and interactivity requests are rejected. |
| `SLACK_APP_ID` | Optional | Also skips messages Noviant's app posts through other tokens, so they aren't indexed. |
| `SLACK_HISTORY_REQUESTS_PER_MINUTE`, `SLACK_EVENTS_DEBOUNCE_MS`, `SLACK_THREAD_LOOKBACK_DAYS`, `SLACK_FULL_RESYNC_HOURS` | Optional | Set `SLACK_HISTORY_REQUESTS_PER_MINUTE=1` for a non-Marketplace app installed in other workspaces. |
| `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET` | Notion | |
| `NOTION_WEBHOOK_VERIFICATION_TOKEN` | Notion webhooks | Without it, Notion webhook signatures can't be checked and Notion updates wait for the schedule. |
| `NOTION_WEBHOOK_LOG_VERIFICATION` | Setup only | Set it to `1` only while capturing the token, then remove it. |
| `NOTION_FULL_RESYNC_HOURS`, `NOTION_REREAD_DAYS` | Optional | Tuning. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub | |
| `GITHUB_WEBHOOK_SECRET` | Optional | For an org-wide hook or GitHub App posting to `/api/webhooks/github`. Per-repo hooks use their own secrets. |
| `GITHUB_AUTO_WEBHOOKS` | Optional | `true` also asks for `admin:repo_hook` and creates a webhook on each repo. |
| `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET` | Linear | |
| `LINEAR_WEBHOOK_SECRET` | Linear webhooks | Without it, Linear webhooks are rejected and updates come from the schedule. |
| `ATLASSIAN_CLIENT_ID`, `ATLASSIAN_CLIENT_SECRET` | Jira, Confluence | The client secret also verifies Jira dynamic webhooks. |
| `ATLASSIAN_WEBHOOK_SECRET` | Optional | For Confluence or Jira system webhooks added by hand. |
| `ATLASSIAN_ACL_MAX_USERS` | Optional | Default 1000. A space or project with more readers than this counts as company-wide. |
| `HUBSPOT_CLIENT_ID`, `HUBSPOT_CLIENT_SECRET` | HubSpot | The secret also verifies HubSpot webhooks. |
| `SALESFORCE_CLIENT_ID`, `SALESFORCE_CLIENT_SECRET` | Salesforce | |
| `SALESFORCE_LOGIN_URL`, `SALESFORCE_API_VERSION` | Optional | A My Domain login host; the API version defaults to `v62.0`. |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | Outlook, OneDrive/SharePoint, Teams, Outlook Calendar | |
| `MICROSOFT_AUTH_TENANT`, `MICROSOFT_GRAPH_NOTIFICATIONS`, `MICROSOFT_EXPAND_GROUPS`, `MICROSOFT_MAIL_LOOKBACK_DAYS`, `MICROSOFT_TEAMS_LOOKBACK_DAYS`, `MICROSOFT_MAX_ATTACHMENT_BYTES`, `MICROSOFT_MAX_DRIVES`, `MICROSOFT_TEAMS_MAX_SUBSCRIPTIONS` | Optional | `MICROSOFT_EXPAND_GROUPS=true` needs `GroupMember.Read.All` with admin consent. |
| `MICROSOFT_APP_ID`, `MICROSOFT_APP_PASSWORD`, `MICROSOFT_APP_TENANT_ID` | Teams **bot** | The Azure Bot registration, separate from the connector app. `MICROSOFT_APP_TENANT_ID` stays empty for a multi-tenant bot. |
| `WHATSAPP_APP_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID` | WhatsApp Embedded Signup | Embedded Signup is hidden until all three are set. The manual connect form works without them. |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | WhatsApp app-level webhook | A random string you choose. |
| `WHATSAPP_GRAPH_VERSION`, `WHATSAPP_MAX_MEDIA_BYTES` | Optional | Default `v23.0` / 5 MB. |
| `ZENDESK_CLIENT_ID`, `ZENDESK_CLIENT_SECRET` | Zendesk | |
| `INTERCOM_CLIENT_ID`, `INTERCOM_CLIENT_SECRET` | Intercom | |
| `SUPPORT_BACKFILL_DAYS` | Optional | Zendesk and Intercom history to backfill. Default 365. |
| `ASANA_CLIENT_ID`, `ASANA_CLIENT_SECRET` | Asana | |
| `ASANA_OAUTH_SCOPES`, `ASANA_WEBHOOKS` | Optional | Scopes default to `default` (full permissions). `false` turns webhooks off. |
| `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET` | Dropbox | The secret also signs webhooks. |
| `BOX_CLIENT_ID`, `BOX_CLIENT_SECRET` | Box | |
| `BOX_WEBHOOK_PRIMARY_KEY`, `BOX_WEBHOOK_SECONDARY_KEY` | Box webhooks | Without them, Box updates arrive on the schedule only. `BOX_WEBHOOKS=false` turns webhooks off. |
| `CONNECTOR_SYNC_BUDGET_MS`, `CONNECTOR_MAX_FILE_BYTES` | Optional | Default 200000 ms per run / 10 MB per file. |

### Jobs, workflows, API, observability (all optional)

| Variable | What it does |
|---|---|
| `JOBS_RUN_INLINE` | `false` leaves manual syncs to the cron or worker instead of starting them right after the request. |
| `JOBS_LOCK_TIMEOUT_MS`, `SYNC_STALE_MINUTES` | Job lock timeout (default 5 min) and when a source stuck in "syncing" counts as stuck (default 30 min). |
| `WORKER_CONCURRENCY`, `WORKER_TICK_MS` | Docker worker only (`npm run worker`). |
| `WORKFLOW_HTTP_ALLOWED_HOSTS` | Extra hosts the workflow HTTP step may call. Admins can also edit a list in Settings → AI. |
| `WORKFLOW_MAX_ACTIVE_RUNS`, `WORKFLOW_MAX_RUNS_PER_DAY`, `WORKFLOW_APPROVAL_TTL_HOURS` | Run caps per workspace (default 25 / 500) and how long an approval stays open (default 72 h). |
| `API_KEY_RATE_LIMIT_PER_MINUTE` | Public API limit per key. Default 60. |
| `EXPORT_STORAGE`, `EXPORT_DB_MAX_BYTES` | `db` forces exports into the database; size cap for that (default 8 MB). |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_SERVICE_NAME` | Turn on OpenTelemetry tracing. Prompt and answer text is never exported. |

Don't set these by hand: the platform or the test runner sets them. `NODE_ENV`, `NEXT_RUNTIME`, `NEXT_PHASE`,
`VERCEL_ENV`, `VERCEL_GIT_COMMIT_SHA`, `VITEST`, `TEST_DATABASE_URL` (tests only).

> Note for engineering, not the owner: [.env.example](../.env.example) has drifted. It still lists `REDIS_URL`,
> `GOOGLE_REDIRECT_URI`, `GMAIL_REDIRECT_URI` and `CORELY_EXTRACTION_MODEL`, which no code reads, and it is missing
> most of the Wave 2-4 variables above.

---

## 3. OAuth apps to register

Every connector's redirect URI is built from `NEXT_PUBLIC_APP_URL`, so the values below are for production. For
local or preview testing, register a **separate dev app** with a localhost redirect URI.

### Google Cloud (Drive, Gmail, Calendar): one OAuth client ([20](../learning/20-google-connectors.md))

- [ ] **APIs & Services → Library:** enable the Google Drive API, Gmail API and Google Calendar API.
- [ ] **OAuth consent screen scopes:**
  - `https://www.googleapis.com/auth/drive.readonly`
  - `https://www.googleapis.com/auth/gmail.readonly`
  - `https://www.googleapis.com/auth/calendar.readonly`
  - `userinfo.email`, `userinfo.profile`
- [ ] **Credentials → OAuth client (Web), authorised redirect URIs:**
  - `<app>/api/sources/google-drive/callback`
  - `<app>/api/sources/gmail/callback`
  - `<app>/api/sources/google-calendar/callback`
- [ ] **Set** `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
- [ ] **Drive push:** verify `noviant.krishilagrawal.dev` in Search Console with the same Google account, then add it
  under APIs & Services → Domain verification. Until then, `changes.watch` fails and Drive syncs on the schedule.
- [ ] **Decide between verification and Internal.** Gmail and Drive scopes are *restricted*, so see decision 9.3.

### Slack: one app for the connector, workflow posts and the bot ([21](../learning/21-slack-notion.md), [32](../learning/32-bots.md), [34](../learning/34-integration-fixes-3a.md))

- [ ] **Create the app** at api.slack.com/apps → Create from manifest.
  - **Redirect URL:** `<app>/api/sources/slack/callback`.
  - **Bot scopes** (`SLACK_BOT_SCOPES` in `modules/sources/connectors/slack-api.ts`):
    - reading: `channels:read`, `channels:history`, `groups:read`, `groups:history`, `mpim:read`,
      `mpim:history`, `im:read`, `im:history`, `users:read`, `users:read.email`, `files:read`;
    - workflow posts: `chat:write`;
    - the bot: `commands`, `app_mentions:read`.
  - **Event Subscriptions:**
    - request URL `<app>/api/webhooks/slack`;
    - bot events `message.channels`, `message.groups`, `message.im`, `message.mpim`, `app_mention`,
      `channel_deleted`, `channel_left`, `group_deleted`, `group_left`, `channel_unarchive`, `group_unarchive`,
      `member_joined_channel`, `member_left_channel`, `file_deleted`.
  - **Slash command** `/noviant`, with request URL `<app>/api/bots/slack/commands`.
  - **Interactivity** on, with request URL `<app>/api/bots/slack/interactivity`.
  - **App Home** with the messages tab enabled, and the bot user set to `always_online: true`.
  - **Token rotation off.** The connector stores one non-expiring bot token.
- [ ] **Set** `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET`, and optionally `SLACK_APP_ID`.
- [ ] **Reconnect every Slack source connected before the scope change** (Sources → Slack → Reconnect). Without that
  it lacks `chat:write`, `commands` and `app_mentions:read`, so the bot and workflow posts don't work, and it may
  also lack private channels, DMs and files. Settings shows "Reconnect Slack" until this is done.
- [ ] **For other companies' workspaces:** turn on "Manage distribution". Marketplace review avoids Slack's
  1 request per minute history limit for non-Marketplace apps (see decision 9.6).

### Notion ([21](../learning/21-slack-notion.md))

- [ ] **Create a public integration** at notion.so/profile/integrations → New integration → Public.
  - Redirect URI: `<app>/api/sources/notion/callback`.
  - Capabilities: *Read content* and *Read user information including email addresses*.
- [ ] **Set** `NOTION_CLIENT_ID` and `NOTION_CLIENT_SECRET`.

### GitHub ([22](../learning/22-github-linear.md))

- [ ] **Create an OAuth App** under Settings → Developer settings → OAuth Apps.
  - Homepage `<app>`.
  - Callback `<app>/api/sources/github/callback`.
- [ ] **Set** `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.
- Scopes requested: `repo read:org read:user user:email`, plus `admin:repo_hook` when `GITHUB_AUTO_WEBHOOKS=true`.
  Org owners may need to approve the app under the org's third-party access settings.

### Linear ([22](../learning/22-github-linear.md), [30](../learning/30-workflows.md))

- [ ] **Create an OAuth application** under Linear → Settings → API → OAuth applications.
  - Callback `<app>/api/sources/linear/callback`.
- [ ] **Set** `LINEAR_CLIENT_ID` and `LINEAR_CLIENT_SECRET`.
- Scopes requested: `read,issues:create,comments:create`. Anyone who connected before the write scopes were added
  must **reconnect Linear**. Until they do, Linear actions fail with "reconnect Linear".

### Atlassian (Jira and Confluence): one app, one callback ([40](../learning/40-atlassian.md))

- [ ] **Create the app** at developer.atlassian.com → Developer console → Create → OAuth 2.0 integration ("Noviant").
  - **Callback URL:** `<app>/api/sources/atlassian/callback`. Both connect routes (`/api/sources/jira/connect` and
    `/api/sources/confluence/connect`) return here.
  - **User identity API:** `read:me`. `offline_access` is requested automatically.
  - **Jira (classic scopes):** `read:jira-work`, `read:jira-user`, `write:jira-work`, `manage:jira-webhook`.
  - **Confluence (granular scopes):** `read:content-details:confluence`, `read:page:confluence`,
    `read:blogpost:confluence`, `read:comment:confluence`, `read:attachment:confluence`, `read:space:confluence`,
    `read:space.permission:confluence`, `read:user:confluence`, `read:group:confluence`, `write:page:confluence`.
    Also the classic scope `search:confluence`.
  - **Distribution → Sharing**, with the privacy policy and vendor details filled in. Without it, only your own
    Atlassian org can connect.
- [ ] **Set** `ATLASSIAN_CLIENT_ID` and `ATLASSIAN_CLIENT_SECRET`.

### HubSpot ([41](../learning/41-crm.md))

- [ ] **Create a public app** at developers.hubspot.com → Apps → Create app.
  - Redirect URL: `<app>/api/sources/hubspot/callback`.
  - Required scopes: `oauth crm.objects.companies.read crm.objects.contacts.read crm.objects.deals.read
    crm.objects.owners.read crm.objects.contacts.write crm.objects.deals.write`.
  - Optional scopes: `tickets sales-email-read`.
- [ ] **Set** `HUBSPOT_CLIENT_ID` and `HUBSPOT_CLIENT_SECRET`.

### Salesforce ([41](../learning/41-crm.md))

- [ ] **Create a Connected App** under Setup → App Manager → New Connected App (or an External Client App).
  - Enable OAuth.
  - Callback `<app>/api/sources/salesforce/callback`.
  - Scopes: **Manage user data via APIs (`api`)** and **Perform requests at any time (`refresh_token, offline_access`)**.
  - **Require PKCE** on, and **Require secret for Web Server Flow** on.
  - Refresh token policy: "valid until revoked".
- [ ] **Set** `SALESFORCE_CLIENT_ID` (the consumer key) and `SALESFORCE_CLIENT_SECRET`.
- Sandboxes connect through `/api/sources/salesforce/connect?environment=sandbox`. The Add-a-source dialog links to it.

### Microsoft 365 (Outlook, OneDrive/SharePoint, Teams, Calendar): one Entra app ([42](../learning/42-microsoft-365.md))

- [ ] **Register the app** in the Entra admin center → App registrations → New.
  - Account types: **multitenant** (any organizational directory).
  - Redirect URI (Web): `<app>/api/sources/microsoft/callback`.
  - **Delegated Graph permissions:** `openid`, `profile`, `email`, `offline_access`, `User.Read`, `Mail.Read`,
    `Mail.Send`, `Calendars.ReadWrite`, `Files.Read.All`, `Sites.Read.All`, `Team.ReadBasic.All`,
    `Channel.ReadBasic.All`, `Chat.Read`, `ChannelMessage.Send`.
  - **Admin-consent permissions:** `ChannelMessage.Read.All`, `ChannelMember.Read.All`, `TeamMember.Read.All`, plus
    `GroupMember.Read.All` only if `MICROSOFT_EXPAND_GROUPS=true`.
  - **Token configuration:** add the optional ID-token claim `xms_edov`, so Noviant can trust verified emails.
  - **Publisher verification** (recommended). Many tenants block unverified multi-tenant apps.
- [ ] **Set** `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET`.
- Each customer's admin grants consent for Teams channels in Entra, or through `<app>/api/sources/microsoft/admin-consent?product=teams`.
  Turning on `MICROSOFT_EXPAND_GROUPS` later means existing OneDrive connections must reconnect.

### Microsoft Teams bot: an Azure Bot, separate from the connector ([32](../learning/32-bots.md))

- [ ] **Create the bot.** Azure portal → Create "Azure Bot" (single tenant recommended). Note the App ID and create a
  client secret.
- [ ] **Set the messaging endpoint.** Configuration → Messaging endpoint `<app>/api/bots/teams/messages`. Then under
  Channels, add Microsoft Teams.
- [ ] **Set** `MICROSOFT_APP_ID`, `MICROSOFT_APP_PASSWORD` and `MICROSOFT_APP_TENANT_ID`.
- [ ] **Package the Teams app.**
  1. Fill in `lib/bots/teams/manifest.template.json`: `{{TEAMS_APP_ID}}` is a new GUID; also `{{MICROSOFT_APP_ID}}`,
     `{{APP_URL}}` and `{{APP_HOST}}`.
  2. Add `color.png` (192×192) and `outline.png` (32×32).
  3. Zip the three files and upload the zip in Teams admin center → Manage apps.
- [ ] **Set the tenant in Noviant.** Settings → Workspace → "Noviant in Slack and Teams" → Microsoft Entra tenant ID.
  Then press Test.

### WhatsApp Business (Meta) ([43](../learning/43-support-messaging.md))

- [ ] **Create the app.** developers.facebook.com → Create app → type *Business* → add *WhatsApp*.
  - Basic settings: App domain `noviant.krishilagrawal.dev` and a privacy policy URL.
  - Copy the IDs into `WHATSAPP_APP_ID` and `WHATSAPP_APP_SECRET`.
- [ ] **Set up Facebook Login for Business.**
  - Valid OAuth Redirect URI: `<app>/api/sources/whatsapp/callback`.
  - Configurations → Create:
    - login variation *WhatsApp Embedded Signup*;
    - access token *System-user token*;
    - assets *WhatsApp accounts*;
    - permissions `whatsapp_business_management` and `whatsapp_business_messaging`.
  - Copy the configuration ID into `WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID`.
- [ ] **Get approval for other businesses.** Business verification, Tech Provider onboarding and App Review (advanced
  access) for both permissions are needed before other businesses can use Embedded Signup.

### Zendesk ([43](../learning/43-support-messaging.md))

- [ ] **Create the OAuth client.** Admin Center → Apps and integrations → APIs → OAuth Clients → Add.
  - Kind *Confidential*.
  - Redirect URL `<app>/api/sources/zendesk/callback`.
  - Scopes requested: `read write`.
- [ ] **Set** `ZENDESK_CLIENT_ID` (the identifier) and `ZENDESK_CLIENT_SECRET`.
- [ ] **Request global OAuth client approval** from Zendesk. Until then only your own Zendesk account can connect.

### Intercom ([43](../learning/43-support-messaging.md))

- [ ] **Create the app.** developers.intercom.com → Your apps → New app → Authentication → *Use OAuth*.
  - Redirect URL `<app>/api/sources/intercom/callback`.
  - Permissions: read admins, read and list users and companies, read conversations, read articles,
    **write conversations**, **write users and companies**.
- [ ] **Set** `INTERCOM_CLIENT_ID` and `INTERCOM_CLIENT_SECRET`.
- [ ] **Publish the app** or get Intercom's review, so other workspaces can install it.

### Asana, Dropbox and Box ([44](../learning/44-asana-dropbox-box.md))

- [ ] **Asana.** app.asana.com/0/my-apps → Create new app.
  - Redirect URL `<app>/api/sources/asana/callback`.
  - **Full permissions** (scope `default`); granular scopes don't cover events or webhooks.
  - Distribution: any workspace.
  - Set `ASANA_CLIENT_ID` and `ASANA_CLIENT_SECRET`.
- [ ] **Dropbox.** dropbox.com/developers/apps → Create app → Scoped access → Full Dropbox.
  - Permissions: `account_info.read`, `files.metadata.read`, `files.content.read`, `sharing.read`.
  - Redirect URI `<app>/api/sources/dropbox/callback`.
  - Set `DROPBOX_APP_KEY` and `DROPBOX_APP_SECRET`.
  - Apply for production status before 500 linked users.
- [ ] **Box.** app.box.com/developers/console → Platform App → Custom App → User Authentication (OAuth 2.0).
  - Redirect URI `<app>/api/sources/box/callback`.
  - Scopes: *Read all files and folders stored in Box* and *Manage webhooks*.
  - Set `BOX_CLIENT_ID` and `BOX_CLIENT_SECRET`.
  - Enterprises that block unpublished apps must enable it in Admin Console → Apps → Custom Apps Manager.

### Customer identity providers (SSO and SCIM), per customer, when the first one arrives ([24](../learning/24-enterprise-identity.md))

- [ ] **Verify the email domain.** The customer adds a DNS TXT record `noviant-verification=<token>`. SSO signs no one
  in before this.
- [ ] **OIDC** (Okta, Entra ID, Google):
  - sign-in redirect URI `<app>/api/auth/sso/oidc/callback`;
  - grant type Authorization Code (Noviant uses PKCE automatically);
  - for Entra, the issuer is `https://login.microsoftonline.com/<tenant-id>/v2.0`, not `common`.
- [ ] **SAML:**
  - the ACS URL and Entity ID shown in Settings → Single sign-on (`<app>/api/auth/sso/saml/<connectionId>/acs`,
    with metadata at `…/metadata`);
  - Name ID = primary email;
  - signed assertions.
- [ ] **SCIM** (Okta, Entra): base URL `<app>/api/scim/v2`, an HTTP header token from Settings → Single sign-on, and
  unique identifier `userName`. Turn on Create, Update, Deactivate and Push Groups. Google has no SCIM to custom apps.

---

## 4. Webhooks and push notifications

Noviant registers some of these itself; the rest must be set up by hand.

| Provider | Endpoint | Owner action |
|---|---|---|
| Slack Events | `<app>/api/webhooks/slack` | [ ] Set it in the Slack app (section 3) and set `SLACK_SIGNING_SECRET`. |
| Slack `/noviant` and buttons | `<app>/api/bots/slack/commands`, `<app>/api/bots/slack/interactivity` | [ ] Set them in the Slack app. |
| Gmail push | `<app>/api/webhooks/gmail` | [ ] In Google Cloud Pub/Sub: (1) create a topic; (2) grant `gmail-api-push@system.gserviceaccount.com` the **Pub/Sub Publisher** role on it; (3) create a **push** subscription to the endpoint with authentication on, using a service account with no other rights (audience = the endpoint URL). Then set `GMAIL_PUBSUB_TOPIC` (`projects/<project>/topics/<topic>`), `GMAIL_PUBSUB_SERVICE_ACCOUNT` and optionally `GMAIL_PUBSUB_AUDIENCE`. |
| Google Drive | `<app>/api/webhooks/drive` | [ ] Domain verification only (section 3). Channels are created and renewed automatically. |
| Notion | `<app>/api/webhooks/notion` | [ ] In the integration's Webhooks tab: API version `2025-09-03`; events `page.created`, `page.content_updated`, `page.properties_updated`, `page.moved`, `page.deleted`, `page.undeleted`, `data_source.*` and `database.*`. To verify: (1) deploy with `NOTION_WEBHOOK_LOG_VERIFICATION=1`; (2) read the token from the logs once; (3) set `NOTION_WEBHOOK_VERIFICATION_TOKEN`; (4) remove the log flag. |
| GitHub | `<app>/api/webhooks/github?sid=<sourceId>` | [ ] Either set `GITHUB_AUTO_WEBHOOKS=true`, or add hooks by hand with the URL, secret and events from `GET /api/sources/github/webhook?sourceId=…` (content type JSON). |
| Linear | `<app>/api/webhooks/linear` | [ ] In the Linear OAuth app, turn on webhooks for Issues, Comments, Projects, Project updates and Documents. Put the signing secret in `LINEAR_WEBHOOK_SECRET`. |
| Jira | `<app>/api/webhooks/atlassian` | Registered automatically (30-day expiry, refreshed by the sync). [ ] After the first real connection, check that deliveries arrive: the JWT has never been seen live. |
| Confluence (optional) | `<app>/api/webhooks/atlassian?source=<sourceId>` | [ ] A Confluence admin adds it under Settings → Webhooks with `ATLASSIAN_WEBHOOK_SECRET`. Otherwise Confluence updates arrive with the hourly sync. |
| HubSpot | `<app>/api/webhooks/hubspot` | [ ] Subscribe to `creation`, `deletion`, `merge`, `restore` and `associationChange` for contact, company, deal and ticket. Also subscribe to `contact.privacyDeletion` and to `propertyChange` for these fields: deal `dealname dealstage amount closedate hubspot_owner_id`; company `name domain hubspot_owner_id`; contact `firstname lastname email hubspot_owner_id`; ticket `subject hs_pipeline_stage hubspot_owner_id`. |
| Salesforce | (none) | Polling every 30 minutes is the contract. Push is not built. |
| Microsoft Graph | `<app>/api/webhooks/microsoft` | Nothing to register: subscriptions are created per source through the API. They need an https `NEXT_PUBLIC_APP_URL`. |
| Teams bot | `<app>/api/bots/teams/messages` | [ ] Set it as the Azure Bot messaging endpoint (section 3). |
| WhatsApp | `<app>/api/webhooks/whatsapp` | [ ] Meta → WhatsApp → Configuration → Webhook: Verify token = `WHATSAPP_WEBHOOK_VERIFY_TOKEN`; subscribe to `messages` and `smb_message_echoes`. Each source's own URL (`…/whatsapp/<sourceId>`) is set automatically. |
| Zendesk | `<app>/api/webhooks/zendesk?source=<id>` | Created automatically, together with the trigger "Noviant: keep tickets in sync", when a Zendesk **admin** connects. |
| Intercom | `<app>/api/webhooks/intercom` | [ ] Subscribe to the topics `conversation.user.created`, `conversation.user.replied`, `conversation.admin.replied`, `conversation.admin.noted`, `conversation.admin.closed`, `conversation.admin.assigned`, `conversation.admin.snoozed`, `conversation.admin.unsnoozed`, `conversation_part.redacted` and `conversation.deleted`. |
| Asana | `<app>/api/webhooks/asana` | Created automatically per project. |
| Dropbox | `<app>/api/webhooks/dropbox` | [ ] Add it under App settings → Webhooks **after deploying**: Dropbox checks the URL with a GET challenge. |
| Box | `<app>/api/webhooks/box` | [ ] Webhooks → Manage signature keys → generate both keys → `BOX_WEBHOOK_PRIMARY_KEY`, `BOX_WEBHOOK_SECONDARY_KEY`. The webhooks themselves are created automatically. |
| Stripe | `<app>/api/billing/webhook` | [ ] Section 7. |

---

## 5. Scheduling: the job runner

Every scheduled job runs through `/api/cron/run` (GET or POST, `Authorization: Bearer <CRON_SECRET>`). That covers
scheduled syncs, webhook-triggered syncs, sync continuations, memory and insights, digests, workflow schedules and
event triggers, watch and subscription renewals, retention, exports and billing reconcile. Each call works for up to
50 s.

**Current state.** [vercel.json](../vercel.json) runs this route once a day (`17 4 * * *`). `011_pg_cron.sql` was
**not** applied in production. So, unless one of the options below is done, scheduled work runs **once a day**.
Manual syncs and bot answers still start right away, through `after()`.

- [ ] **Pick one scheduler** (decision 9.1):
  - **Option A: Supabase pg_cron, every 5 minutes. Works on Vercel Hobby.** See
    [prisma/sql/011_pg_cron.sql](../prisma/sql/011_pg_cron.sql).
    1. Supabase → Database → Extensions: enable `pg_cron` and `pg_net`.
    2. In the SQL editor, run once:
       `select vault.create_secret('https://noviant.krishilagrawal.dev/api/cron/run', 'corely_cron_url');`
       and `select vault.create_secret('<the CRON_SECRET value>', 'corely_cron_secret');`.
    3. Run the file to schedule `corely-run-jobs`.
    4. Check the runs with `select * from cron.job_run_details order by start_time desc limit 20;`.
    5. If you rotate `CRON_SECRET`, also run `vault.update_secret`.
  - **Option B: Vercel Pro.** Change the `vercel.json` schedule to `*/5 * * * *`. Hobby rejects deploys with crons
    more frequent than daily.
  - **Option C: run the Docker `worker`** service ([docker-compose.yml](../docker-compose.yml)) on a host with no time
    limit.
- **Limits:**
  - The cron, sync and config routes declare `maxDuration = 300`. Connectors stop at a 200 s budget and continue in a
    follow-up job, so they also fit on Hobby.
  - Bot answer jobs older than 10 minutes are dropped. This is safe because they normally start right away.

---

## 6. Supabase

- [x] Production schema and SQL migrated on 2026-11-30: `corely_000_extensions`, `corely_001_schema_waves_1_to_4`,
  then `corely_sql_<file>` for every file in `prisma/sql/` except `011_pg_cron`. RLS is on with no policies.
- [ ] **Create a private Storage bucket named `exports`** (not public; only the service role writes). Then set
  `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in Vercel. Without the bucket, workspace exports over
  8 MB fail.
- [ ] **pg_cron, pg_net and the Vault secrets**, if you choose option A in section 5.
- [ ] **Use the pooled connection string** (port 6543, `?pgbouncer=true`) for `DATABASE_URL` in Vercel.
- [ ] **Leave two advisor findings as they are:**
  - "RLS enabled, no policy" is intended: it denies everything to the public API.
  - `vector` in the `public` schema predates this work. Moving it is optional (decision 9.10).
- [ ] **Future schema changes:** never run `prisma db push` against production. Apply the schema diff plus the new
  `prisma/sql` files as named Supabase migrations ([15](../learning/15-db-sync.md)).

---

## 7. Stripe ([26](../learning/26-billing.md))

- [ ] **Create the products**, each with per-unit recurring prices (per seat):
  - **Team:** $20 per seat per month and $192 per seat per year;
  - **Business:** $40 per seat per month and $384 per seat per year.
- [ ] **Put the four price ids** into `STRIPE_PRICE_TEAM_MONTHLY`, `STRIPE_PRICE_TEAM_ANNUAL`,
  `STRIPE_PRICE_BUSINESS_MONTHLY` and `STRIPE_PRICE_BUSINESS_ANNUAL`. Optionally set `STRIPE_PRICE_ENTERPRISE`.
- [ ] **Add the webhook endpoint** `<app>/api/billing/webhook` with these events: `checkout.session.completed`,
  `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`
  and `invoice.payment_failed`. Put its signing secret in `STRIPE_WEBHOOK_SECRET`.
- [ ] **Configure the Customer Portal:**
  - invoice history, payment method update and cancel;
  - subscription update (seat quantity, and switching between the four prices).

  Optionally set `STRIPE_PORTAL_CONFIGURATION_ID`.
- [ ] **Turn on Smart Retries / dunning for at least 7 days.** This matches Noviant's 7-day grace period.
- [ ] **Set `STRIPE_SECRET_KEY`.** Use test keys first: `stripe listen --forward-to localhost:3200/api/billing/webhook`
  and the card 4242 4242 4242 4242.
- **Enterprise customers:** set `plan='enterprise'` and `seat_limit` on the workspace row, or give them a subscription
  on `STRIPE_PRICE_ENTERPRISE`.

---

## 8. Email and CAPTCHA

- [ ] **Resend** ([13](../learning/13-platform-hardening.md)):
  1. Create an account.
  2. Verify the sending domain (the DKIM and SPF DNS records for `noviant.krishilagrawal.dev` or a subdomain).
  3. Set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY` and `EMAIL_FROM` (for example `Noviant <no-reply@noviant.krishilagrawal.dev>`).

  Email is needed for password reset, invites, email verification codes and digests.
- [ ] **Cloudflare Turnstile** ([51](../learning/51-platform-integration.md)):
  1. Create a widget for `noviant.krishilagrawal.dev`.
  2. Set `TURNSTILE_SECRET_KEY` and `NEXT_PUBLIC_TURNSTILE_SITE_KEY`.
  3. **Redeploy**, so the CSP allows `challenges.cloudflare.com`.

  Test keys for local use are in note 51.

---

## 9. Decisions waiting on the owner

- [ ] **9.1 Scheduler.** Options:
  - (a) Supabase pg_cron with Vercel Hobby;
  - (b) Vercel Pro with a 5-minute cron;
  - (c) a separate Docker worker.

  Recommendation: (a) now. Move to (b) when the product is sold, because Vercel's Hobby plan is meant for
  non-commercial use. Section 5 has the steps.
- [ ] **9.2 Should any role get `sources:read_all`** (read every source, including private ones)? Options: no one
  (the current default), or an opt-in "Compliance" role ([11](../learning/11-data-access.md)).
- [ ] **9.3 Google restricted scopes** (Gmail, Drive). Options:
  - (a) keep the OAuth app *Internal* to one Google Workspace org;
  - (b) go through Google verification and a CASA security assessment so any company can connect.
- [ ] **9.4 Teams bot tenancy.** Options:
  - (a) single-tenant, which answers only your tenant;
  - (b) one bot registration per customer;
  - (c) a multi-tenant bot (Azure is deprecating creation of new multi-tenant bots).

  Government clouds are not supported ([32](../learning/32-bots.md)).
- [ ] **9.5 Prices, plan limits and the default AI budget per plan.** These are product decisions, all changed in
  `lib/billing/plans.ts`. Also decide whether to set a default `llmMonthlyBudgetUsd`, or leave it to each workspace
  in Settings → AI.
- [ ] **9.6 Distribution reviews.** Decide which connectors must work for other companies at launch, then start the
  reviews that take time:
  - Slack Marketplace;
  - Google verification;
  - Microsoft publisher verification;
  - Atlassian Sharing;
  - Zendesk global OAuth;
  - Intercom app review;
  - Meta App Review and Tech Provider status;
  - Dropbox production status.
- [ ] **9.7 Git history clean-up.** Options: (a) rotate the token only (enough for security); or (b) also rewrite
  history to drop `.mcp.json` and `docs/reports/`, then force-push and have everyone re-clone.
- [ ] **9.8 Error tracking and SLOs.** Options: none (JSON logs only), Sentry (or similar), or an OpenTelemetry
  backend through `OTEL_EXPORTER_OTLP_ENDPOINT`. Nothing is set up today.
- [ ] **9.9 Small schema additions.** Each needs a yes or no:
  - `Insight.userId`, for per-user insights (today insights are workspace-wide, built from content visible to
    everyone);
  - a "recently deleted" bin for memory (bulk delete has no undo);
  - nullable `oauth_states.user_id`, so OIDC state can live on the server;
  - a KMS envelope for encryption keys instead of an env keyring.
- [ ] **9.10 Move the `vector` extension out of `public`.** This is a Supabase advisor warning. Options: leave it, or
  move it to `extensions` in a planned migration (`match_chunks` and the vector columns must keep working).
- [ ] **9.11 Group membership for Google Groups.** Reading Google Groups members needs the Admin SDK Directory API
  (an admin-granted scope). Options: add it so files shared with a Google Group match their members, or keep the
  current behaviour (those files are visible to the person who connected them only).
- [ ] **9.12 Slack channel answers.** By default, answers are posted in the thread only when every source they used
  is workspace-public; otherwise only the asker sees them. Each workspace admin can choose "Only to the person who
  asked" instead. Decide whether new workspaces should default to the stricter setting.
