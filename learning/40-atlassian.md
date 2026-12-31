# 40 · Atlassian: Jira and Confluence connectors (CON-19)

## What we built

- **One Atlassian OAuth 2.0 (3LO) app** for both products.
  - [atlassian-client.ts](../modules/sources/connectors/atlassian-client.ts): token exchange and refresh, rotating refresh tokens, accessible-resources, `/me`, and a per-source client for `https://api.atlassian.com/ex/{jira|confluence}/{cloudId}/…` with retries, 429 `Retry-After` handling and a single refresh on 401.
  - [atlassian-connect.ts](../modules/sources/connectors/atlassian-connect.ts): the connect and callback logic.
  - Routes: [`/api/sources/jira/connect`](../app/api/sources/jira/connect/route.ts) and [`/api/sources/confluence/connect`](../app/api/sources/confluence/connect/route.ts) start the flow. Both come back to [`/api/sources/atlassian/callback`](../app/api/sources/atlassian/callback/route.ts).
- **Jira** ([jira.ts](../modules/sources/connectors/jira.ts)):
  - Indexes issues: summary, description (ADF → text), type, priority, status, assignee, reporter, labels, components, sprint, epic/parent, due date and every unrestricted comment.
  - Adds one document per project.
  - Syncs incrementally with enhanced JQL search (`POST /rest/api/3/search/jql`, `nextPageToken`).
- **Confluence** ([confluence.ts](../modules/sources/connectors/confluence.ts)):
  - Indexes spaces, pages and blog posts (storage format → text with `#` headings, a breadcrumb and footer comments).
  - Indexes PDF, Office and text attachments through `modules/sources/parsers`.
  - Syncs incrementally with CQL (`/wiki/rest/api/content/search`, cursor paging).
- **Text conversion** ([atlassian-text.ts](../modules/sources/connectors/atlassian-text.ts)): ADF → text, storage XHTML → text, and text → ADF/storage for actions.
- **ACLs** ([atlassian-acl.ts](../modules/sources/connectors/atlassian-acl.ts)): reader sets per permission layer, group expansion with a cap, and intersection of layers.
- **Webhooks**:
  - [atlassian-webhooks.ts](../modules/sources/connectors/atlassian-webhooks.ts) handles verification, planning and Jira dynamic registration.
  - The receiving route is [app/api/webhooks/atlassian](../app/api/webhooks/atlassian/route.ts).
  - Verification functions: `verifyAtlassianWebhookJwt` and `verifyAtlassianSignature`.
- **Actions** ([lib/actions/providers/atlassian.ts](../lib/actions/providers/atlassian.ts)): `jira.create_issue`, `jira.add_comment`, `jira.transition_issue` and `confluence.create_page`.
  - All of them require approval.
  - They run as the acting person's own connection.
- **Job**: `atlassian.continue_sync` ([lib/jobs/register/atlassian.ts](../lib/jobs/register/atlassian.ts)) resumes time-boxed backfills.
- **Catalog entries**: [catalog/atlassian.ts](../app/dashboard/sources/components/catalog/atlassian.ts).

## Decisions

- **One callback URL, product in the OAuth state.**
  - The Atlassian console takes one callback URL per app, so both connect routes use `provider: "atlassian"` in `oauth_states` and keep `{ product }` in its data.
  - Each product asks only for its own scopes. A Confluence admin never has to consent to Jira scopes.
- **One Source per site.**
  - `accessible-resources` lists every site the grant covers. We create or update one source per site whose granted scopes include the product, matched on `config.cloudId`, so reconnecting updates the source in place.
  - Sources created by one consent share `config.atlassianGrantId`. A refresh writes the rotated pair to all of them, because otherwise the siblings would hold a dead refresh token.
- **Rotating refresh tokens.**
  - Every refresh is saved at once with compare-and-set on the old ciphertext.
  - If a racing worker rotated first, the loser's `invalid_grant` falls back to the pair the winner saved (tested).
- **Cursor = newest `updated` / `lastmodified`, advanced page by page (ascending order).**
  - JQL and CQL dates are minutes in the *user's* time zone. We format in the zone from `/myself` or `/user/current` with a 5-minute overlap. If the zone is unknown we use UTC with a 15-hour overlap.
  - Items whose stored version or `updated` matches are skipped, so the overlap costs only reads.
- **Deletions.**
  - Jira:
    - `jira:issue_deleted` webhooks delete at once.
    - Webhook hints re-read issues with `id IN (…)`; missing ones are deleted.
    - A daily reconcile lists the ids in each project.
  - Confluence:
    - Hints re-read pages with `id IN (…)`; trashed or missing pages are deleted along with their attachments.
    - A daily reconcile runs per space.
  - Both reconciles **resume per project/space** (`cursor.reconcile.done`), so one that doesn't fit in the 200 s budget can't loop continuations forever.
  - A completed first backfill counts as the first reconcile.
- **ACL mapping (CON-02).**
  - Jira project → users with `BROWSE_PROJECTS`, from `GET /rest/api/3/user/permission/search`.
    - If that is refused (4xx), we use the project's **role actors** (`/project/{key}/role/*`, users plus expanded groups). This is an approximation: it ignores permission-scheme grants to groups or application roles outside the project roles, and needs project admin.
    - If that fails too, the project is **owner-only** and the run is `partial` with a message.
  - Issues with a **security level** → the users from `GET /rest/api/3/user/viewissue/search?issueKey=` (capped, narrow). Fallback: reporter + assignee + owner.
  - Comments with `visibility` (restricted to a role or group) are not indexed at all.
  - Confluence:
    - Layer 1 is the space's `read` permission (`GET /wiki/api/v2/spaces/{id}/permissions`, users and groups). Anonymous access → none.
    - The next layers are the view restrictions of each ancestor and of the page itself (`/wiki/rest/api/content/{id}/restriction/byOperation/read`, using the expand when it is complete).
    - Layers **intersect** on account id.
    - If a space's permissions are unreadable, its pages are owner-only and the run is `partial`.
  - Groups are expanded into members (`external_user` "atlassian" + accountId, plus the email when the profile shows it). One-layer documents also keep `external_group` principals for a future group store.
  - **Approximation:**
    - A top layer (space/project) wider than `ATLASSIAN_ACL_MAX_USERS` (default 1000), or one that includes a group too big to expand, counts as company-wide → `source`. This is how "all licensed users" spaces and projects become workspace-visible instead of creating thousands of rows per document.
    - Page and issue layers never widen: unexpanded groups stay group-only.
    - Unknown permission principal kinds (roles, access classes) are ignored, which can only narrow.
  - Access changes:
    - Project access is fingerprinted every run and re-applied to unchanged issues.
    - Confluence restriction changes don't bump a page's version, so the daily reconcile recomputes page access against the stored rows and re-applies when it differs. A space permission change forces that pass.
- **Confluence APIs.** v1 CQL search and the restriction and group endpoints stay, because they have no v2 equivalent. Spaces, space permissions, footer comments, hinted attachments and page creation use v2, which only accepts granular scopes. So Confluence requests granular scopes.
- **Actions write scopes.**
  - Jira uses `write:jira-work`.
  - Confluence uses `write:page:confluence`, the granular scope for v2 `POST /wiki/api/v2/pages`. The classic `write:confluence-content` only covers the deprecated v1 content API.
  - `availability()` checks the scopes recorded in `config.scope` and tells older connections to reconnect.

## Gotchas

- `jira:issue_deleted` and the dynamic webhook ids are **numbered per site**: two Noviant sources on different sites can both own webhook id 7. The webhook route also matches the site in the payload (a cloudId in an `api.atlassian.com/ex/jira/<cloudId>` URL, or the `*.atlassian.net` host). A delivery that names no site is applied only when exactly one source matches (tested).
- Enhanced JQL search rejects unbounded JQL, so every query carries a restriction (`updated >= …`, `project = …`, `id IN …`).
- Jira timestamps use `+0000` offsets without a colon. `parseJiraDate` normalises them.
- Storage format: verbatim blocks (code macros, CDATA) are stashed and restored *after* whitespace clean-up, or their indentation is lost. Table cells must be joined before rows are split, or a whole table collapses onto one line.
- Next.js route files may only export handlers and config, so the routing helpers (`payloadSite`, `siteMatches`) live in `atlassian-webhooks.ts`.
- Tests that upsert the same ExternalIdentity account id from two files race in parallel runs. Use distinct ids per file.

## How to test it

```bash
npx vitest run modules/sources/connectors/atlassian-text.test.ts modules/sources/connectors/atlassian-acl.test.ts modules/sources/connectors/atlassian-webhooks.test.ts
TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test \
  npx vitest run modules/sources/connectors/atlassian-client.test.ts modules/sources/connectors/atlassian-connect.test.ts \
  modules/sources/connectors/jira.test.ts modules/sources/connectors/confluence.test.ts \
  lib/actions/providers/atlassian.test.ts app/api/webhooks/atlassian
```

Manual check, once the app is registered:

1. Sources → Add → Jira (or Confluence) → consent and pick a site.
2. Expect a toast and a queued sync.
3. Open a restricted page or a secured issue and confirm that a teammate without access doesn't get it in Ask.

## Still open (needs the owner)

1. **Register the app** at developer.atlassian.com → Developer console → Create → **OAuth 2.0 integration** (name it "Noviant").
   - **Authorization** → OAuth 2.0 (3LO) → Callback URL: `https://noviant.krishilagrawal.dev/api/sources/atlassian/callback`. Add a localhost or preview callback only on a separate dev app.
   - **Permissions** → add *User identity API*: `read:me`. `offline_access` is requested automatically by the authorize URL.
   - **Permissions** → *Jira API* → classic scopes: `read:jira-work`, `read:jira-user`, `write:jira-work`, `manage:jira-webhook`.
   - **Permissions** → *Confluence API* → granular scopes: `read:content-details:confluence`, `read:page:confluence`, `read:blogpost:confluence`, `read:comment:confluence`, `read:attachment:confluence`, `read:space:confluence`, `read:space.permission:confluence`, `read:user:confluence`, `read:group:confluence`, `write:page:confluence`. Also the classic scope `search:confluence`.
   - **Distribution** → set to *Sharing* (required for customers outside your own Atlassian org), with the privacy policy and vendor fields filled in.
   - Env on Vercel: `ATLASSIAN_CLIENT_ID`, `ATLASSIAN_CLIENT_SECRET`.
2. **Webhooks.**
   - Jira: the connector registers dynamic webhooks itself (30-day expiry, refreshed by the hourly sync) to `https://noviant.krishilagrawal.dev/api/webhooks/atlassian`. They are signed with a JWT using the client secret.
     - Registration errors are stored in `Source.config.jiraWebhooks.error`. Polling keeps the index current either way.
     - Verify after the first real connect that deliveries arrive. Atlassian documents the JWT for OAuth 2.0 apps, but we have not seen a live one.
   - Confluence: OAuth 2.0 apps can't register webhooks through the API. Optionally, a Confluence admin adds a webhook (Settings → Webhooks) pointing at `https://noviant.krishilagrawal.dev/api/webhooks/atlassian?source=<sourceId>`, using the secret in `ATLASSIAN_WEBHOOK_SECRET`. Jira system webhooks can use the same pattern. Without one, Confluence updates arrive within the hourly sync.
3. Optional: `ATLASSIAN_ACL_MAX_USERS` (default 1000) is the size above which a space or project counts as company-wide.
4. Disconnecting a Jira source leaves its dynamic webhooks registered until they expire. Deliveries then match no source and are ignored. `deleteJiraWebhooks()` exists for the source-cleanup owner to call.
5. Not indexed yet: Confluence inline comments and footer-comment replies, Jira worklogs and attachments, and archived Confluence content (removed on reconcile).
