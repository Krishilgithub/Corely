# 22 · GitHub and Linear connectors

Wave 2, agent B3. Closes CON-05, CON-06, CON-09, CON-10 and CON-13 for GitHub and Linear, plus the GitHub/Linear part of CON-02.

## What we built

- **GitHub** ([`github.ts`](../modules/sources/connectors/github.ts)) on the shared pipeline: every repo the token sees (or the picker's `config.selectedRepos`), fully paginated. Indexes the README and docs markdown on the default branch ([`github-content.ts`](../modules/sources/connectors/github-content.ts): root `*.md`, `docs/`, `doc/`, `.github/`…, max 256 KB and 300 files per repo), issues + comments, PRs + description, comments, reviews and review comments, discussions (GraphQL, with comment pagination and replies) and releases.
- **Client** ([`github-client.ts`](../modules/sources/connectors/github-client.ts)): Octokit with its own throttle/retry plugins off. One `request` hook runs every REST/paginate/GraphQL call through `withRetry`. Primary limits (`x-ratelimit-remaining: 0` + `x-ratelimit-reset`) and secondary limits (`retry-after`, or the "secondary rate limit" message, which waits 60 s) become `HttpError(429)`.
- **ACLs** ([`github-acl.ts`](../modules/sources/connectors/github-acl.ts)): public repos get `source`. Private and internal repos get `restricted`, limited to the collaborators (`affiliation=all`, paginated, cached per run) as `external_user`/github/lower-cased login, plus their public email (up to 200 profile lookups per run). When the access fingerprint changes, the new list is re-applied to every document of the repo.
- **Webhooks**: [`app/api/webhooks/github`](../app/api/webhooks/github/route.ts) checks `X-Hub-Signature-256` with the source's own secret (`?sid=`) or `GITHUB_WEBHOOK_SECRET`. It deletes items at once (issue, discussion or release deleted, docs file removed in a push, repository deleted) and queues hinted syncs ([`github-webhooks.ts`](../modules/sources/connectors/github-webhooks.ts)). [`/api/sources/github/webhook`](../app/api/sources/github/webhook/route.ts) shows the URL, secret and events to source managers (audited) and rotates the secret. With `GITHUB_AUTO_WEBHOOKS=true` the connect flow asks for `admin:repo_hook` and the sync creates or updates one webhook per repo, and deletes it when the repo leaves the scope.
- **Linear** ([`linear.ts`](../modules/sources/connectors/linear.ts), [`linear-client.ts`](../modules/sources/connectors/linear-client.ts)): issues with every comment page, projects (description + content), project updates and documents. Tokens are refreshed 5 minutes before expiry and once more on a 401. The rotated pair is saved encrypted (optimistic `updateMany where refreshToken = old`). A refused refresh raises `LinearAuthError` with a "Reconnect Linear" message. Issues in private teams get `restricted` (members' Linear ids + emails). A project, update or document is restricted only when all of its teams are private.
- **Linear webhooks**: [`app/api/webhooks/linear`](../app/api/webhooks/linear/route.ts) checks the `Linear-Signature` HMAC with `LINEAR_WEBHOOK_SECRET` or the per-source `config.webhookSecret`, plus a `webhookTimestamp` within 5 minutes. Sources are found through `config.linearOrgId`.
- **Callbacks**: both record an `ExternalIdentity` (GitHub lower-cased login + primary verified email; Linear user id + email), call `assertWithinLimit("sources")` before creating a source (`?error=plan_limit`), log an audit entry and queue the first sync. On GitHub the first sync waits 3 minutes so the repo picker can be saved first.
- **Jobs** ([`lib/jobs/register/github-linear.ts`](../lib/jobs/register/github-linear.ts)): `github-linear.continue_sync`. A run that uses up its time budget (`CONNECTOR_SYNC_BUDGET_MS`, default 200 s) saves its cursors and schedules this job, which queues the next sync a minute later.

## Decisions

- **Ascending `since` pass, checkpointed after every item** (GitHub issues/PRs): the first backfill and every incremental run use the same code and both can resume. The checkpoint goes back 1 s because `since` may be exclusive. Linear only orders by updatedAt descending, so its pass saves the page cursor plus the newest timestamp it has seen, and moves `since` forward only when the pass finishes.
- **Finding deletions without touching every document**: each day (and on manual syncs) a reconcile lists only ids (issues/PRs, discussions, releases; Linear in pages of 250) and calls `deleteDocuments` for the gaps. Docs files are compared against the git tree whenever the tree sha changes. `purgeUnseen` is never called: incremental runs skip unchanged items, so their `lastSeenAt` would go stale and purge would delete live documents.
- **Skip by timestamp before fetching comments**: an issue whose `updated_at` matches the stored `sourceUpdatedAt` costs no extra API calls.
- **New GitHub ids** `gh:<repoId>:<kind>:<n>`. A repo's documents can then be removed by prefix, and renames don't change ids. The old `readme_/issue_/pr_` documents are deleted once every repo has finished its backfill. Linear issue ids are unchanged.
- **Archived Linear issues stay** (labelled "Archived"), because Linear auto-archives finished work and people still ask about it. Trashed issues are removed. Archived projects, documents and updates are removed, because archiving is how Linear deletes them.
- **Fail closed**: if we may not list a repo's collaborators (needs push access), only the connecting login is allowed. A Linear team we cannot see is restricted to the viewer.
- **Hints merge into a queued job**, so two quick events both reach the run. If the sync is already running, the hint is dropped and the cursors pick the change up on the next run.

## Gotchas

- Next route files may export only handlers/config, so `githubScopes` lives in `github-client.ts`.
- Octokit's paginate iterator keeps its URL when a page throws, so retrying inside the request hook is safe.
- Linear signals rate limits as HTTP 400 with `extensions.code = RATELIMITED` as well as 429. Reset headers are in epoch ms.
- `Source.config` is returned by `GET /api/sources`, so the webhook secret is stored encrypted (AES-GCM, useless without the key).

## How to test it

```bash
DB=postgresql://postgres@localhost:5433/corely_test
TEST_DATABASE_URL=$DB DATABASE_URL=$DB npx vitest run modules/sources/connectors/github modules/sources/connectors/linear \
  app/api/webhooks/github app/api/webhooks/linear
```
These tests run Octokit against a fake `fetch` (Link-header pagination, a rate-limited first call), cover cursors, ACLs, deletions, Linear refresh/rotation/401 and both signature checks.

## Still open

- **Owner**:
  - **GitHub OAuth App** (Settings → Developer settings → OAuth Apps). Homepage `https://noviant.krishilagrawal.dev`. Callback `https://noviant.krishilagrawal.dev/api/sources/github/callback`. Set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. Scopes requested: `repo read:org read:user user:email`, plus `admin:repo_hook` when `GITHUB_AUTO_WEBHOOKS=true`. Org owners may need to approve the app under the org's third-party access settings.
  - **GitHub webhooks**: automatic (above), or add them by hand. Use the URL and secret from `GET /api/sources/github/webhook?sourceId=…` (`https://noviant.krishilagrawal.dev/api/webhooks/github?sid=<sourceId>`), content type JSON, and the events listed there. A GitHub App or org-wide hook can instead post to `/api/webhooks/github` with `GITHUB_WEBHOOK_SECRET`.
  - **Linear OAuth app** (Linear → Settings → API → OAuth applications). Callback `https://noviant.krishilagrawal.dev/api/sources/linear/callback`, scope `read`. Set `LINEAR_CLIENT_ID` and `LINEAR_CLIENT_SECRET`. Turn on webhooks with URL `https://noviant.krishilagrawal.dev/api/webhooks/linear` and resource types Issues, Comments, Projects, Project updates and Documents, then put the signing secret in `LINEAR_WEBHOOK_SECRET`.
- **Other areas**:
  - Done: the source settings dialog has a "Live updates" tab that uses `/api/sources/github/webhook` ([67](67-roadmap-quick-wins.md)).
  - `GET /api/sources` should strip `config.webhookSecret`.
  - `[sourceId]/github/repos` lists only the first 100 repos and should paginate.
  - `[sourceId]/config` should queue a sync when the scope changes.
  - Source deletion should delete auto-created GitHub hooks (the ids are in `syncCursor.repos[*].hookId`).
  - `lib/freshness.ts` needs decay rates for `github_doc`, `github_readme`, `github_discussion`, `github_release`, `linear_project`, `linear_project_update` and `linear_document`.
  - Retrieval (B4) must match `external_user` github principals against lower-cased logins.
- GitHub reads discussion replies only up to 30 per comment.
