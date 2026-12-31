# Noviant design

The one document to read first. It explains what Noviant is, how it is built and how the UI is meant to look.
Each section links to the code and to the learning note (`learning/NN-*.md`) that holds the detail and the history.
Production: https://noviant.krishilagrawal.dev (Vercel, Supabase Postgres). Owner to-dos: [docs/OWNER_CHECKLIST.md](docs/OWNER_CHECKLIST.md).

## 1. What Noviant is

Noviant is an enterprise knowledge product. It connects a company's tools, indexes their content with the
permissions each tool already enforces, and answers questions with numbered, verified citations. It is for IT admins
and team leads at large companies.

- **Connectors (21 source types):** Slack, Google Drive, Gmail, Google Calendar, Notion, GitHub, Linear, Jira,
  Confluence, HubSpot, Salesforce, Microsoft 365 (Outlook mail, OneDrive/SharePoint, Teams, Outlook Calendar),
  WhatsApp Business, Zendesk, Intercom, Asana, Dropbox, Box, plus file upload. The list lives in
  [catalog.ts](app/dashboard/sources/components/catalog.ts) and the sync registry in [lib/jobs/connectors.ts](lib/jobs/connectors.ts).
- **Ask Noviant:** hybrid search plus Claude, with every answer scoped to what the asker may open.
- **Memory:** decisions, facts, risks and commitments extracted from content, with history and supersede chains.
  Admins can review, correct and forget any of it.
- **Insights and digests:** stale knowledge, blockers, contradictions and a weekly or daily email.
- **Workflows:** triggers and steps that act in other tools (post to Slack, create a Jira issue, send mail…).
  External steps wait for human approval.
- **Bots:** `/noviant` and `@Noviant` in Slack, and a Microsoft Teams bot.
- **Enterprise:** SSO (OIDC and SAML), SCIM, TOTP MFA, several workspaces per person, a hash-chained audit log,
  retention, export and erasure, scoped API keys, and Stripe billing.

The scope was settled by the owner on 2026-11-29: build everything, including actions in other tools ([00](learning/00-gap-analysis.md)).

## 2. Product surface

The desktop sidebar comes from [nav-model.ts](app/dashboard/components/nav-model.ts). The phone tab bar
(Home, Ask, Sources, Menu) comes from [mobile/routes.ts](app/dashboard/components/mobile/routes.ts).

| Area | Route | What it does |
|---|---|---|
| Home | `/dashboard` | Ask hero, KPI tiles, recent questions, "Found in your content" insights, workspace signals |
| Ask Noviant | `/dashboard/ask` | Streaming answers with citations; chat history (private, or shared with the workspace); action proposal cards with Confirm and Edit |
| Projects | `/dashboard/projects`, `/[id]` | Groups documents by linked scopes (folders, repos, channels, Jira projects, Confluence spaces…); AI summary; project memory |
| Memory | `/dashboard/memory` | Workspace memory with status filters, decision history and snapshots. `?view=manage` is admin governance ([35](learning/35-memory-governance.md)) |
| Insights | `/dashboard/insights` | Insights found in content, plus rule-based workspace health (`?view=health`) |
| Sources | `/dashboard/sources` | Connect and disconnect, choose who sees each source, pick folders, repos, sites and calendars, sync history, "Learn from this source" switch |
| Teams | `/dashboard/teams`, `/[id]` | Teams and their members (SCIM groups map to teams) |
| Automations | `/dashboard/workflows` | Workflow builder (trigger, steps, conditions, test run, run history, resolving steps that need attention) |
| Approvals | `/dashboard/approvals` | Inbox of pending external actions; the nav shows a badge |
| Notifications | `/dashboard/notifications` | Read state per person |
| Profile | `/dashboard/profile` | Name, password, theme, two-factor, connected accounts, digest preferences |
| Settings | `/dashboard/settings/<tab>` | Workspace (incl. Slack and Teams bots), Members (roles), AI (budget, workflow HTTP allow-list), Billing, Data & privacy, Security, Single sign-on, API keys, Audit log ([tabs.ts](app/dashboard/settings/components/tabs.ts)) |
| Menu | `/dashboard/menu` | Phone-only index of every page |
| Auth | `/login`, `/login/mfa`, `/login/sso`, `/signup`, `/reset-password` | Turnstile CAPTCHA on signup, forgot password, and sign-in after repeated failures |
| Public site | `/`, `/pricing`, `/about`, `/blog`, `/changelog`, `/careers`, `/contact`, `/privacy`, `/terms`, `/cookie`, `/dpa` | Marketing. Pricing comes from the same [plans.ts](lib/billing/plans.ts) the server enforces |
| Public API | `/api/v1/*` | `ask`, `search`, `documents`, `sources`, `openapi.json` |
| Bots | Slack, Teams | Answers inside the chat tools ([32](learning/32-bots.md)) |

Rule from [01](learning/01-ui-build.md): **the UI is honest.** Anything the backend does not do is removed or labelled
"Not available yet". The UI never shows fake numbers or fake success.

## 3. System design

```
 Browser / Slack / Teams / API key                 Providers (Slack, Google, Graph, Atlassian, ...)
        │                                                   │ webhooks            ▲ OAuth + REST
        ▼                                                   ▼                     │
 middleware.ts (session JWT check) ──► app/api/** route handlers ──────────────────┤
        │                              auth() / requirePermission()                │
        │                     ┌─────────────┼───────────────┐                     │
        │                     ▼             ▼               ▼                     │
        │              /api/ask, v1   workflows +      sources/*/sync ──► jobs table (Postgres queue)
        │              lib/retrieval  approvals             ▲                │  runDueJobs (cron / worker / after())
        │                     │             │               │ enqueue        ▼
        │                     ▼             ▼          lib/events ◄── handlers: source.sync, memory.*, digest.*,
        │              Claude (answers,  lib/actions            emit      workflows.*, billing.*, retention.*
        │              rerank, memory)   (registry)                         │
        │                     │                                             ▼
        ▼                     ▼                           modules/sources/pipeline.ts ─► OpenAI embeddings
                 Postgres + pgvector + pg_trgm (Supabase): documents, chunks, ACLs, memory, audit chain
```

### Request path

1. [middleware.ts](middleware.ts) rejects `/dashboard/*` requests without a valid session JWT. They go to
   `/login?next=…`. A pending-MFA JWT goes to `/login/mfa`.
2. Route handlers call `auth()` or `requirePermission()` from [lib/auth-server.ts](lib/auth-server.ts). These check the
   `sessions` row (not revoked, not expired, user not deactivated) and return `{ user, workspace, session }`.
   Responses go through [lib/api-response.ts](lib/api-response.ts).
3. [app/api/route-auth.test.ts](app/api/route-auth.test.ts) parses every route file and fails CI if a handler never
   reaches an auth, cron-secret, OAuth-state or webhook-signature check.
4. Security headers (CSP, HSTS, `frame-ancestors 'none'`…) are set in [next.config.ts](next.config.ts). Logs are JSON
   with redaction ([lib/logger.ts](lib/logger.ts)). OpenTelemetry is optional ([instrumentation.ts](instrumentation.ts)).
   `GET /api/health` reports database latency.

### Auth, sessions, SSO, SCIM, MFA ([10](learning/10-auth-sessions.md), [24](learning/24-enterprise-identity.md))

- **Sessions are server-side** ([lib/session.ts](lib/session.ts)). The `corely_session` cookie is a JWT carrying only
  `sid`, `userId`, `workspaceId`, the audience `corely:session` and `typ`. The `sessions` row is the authority, so
  logout, a password change, deactivation and "sign out other devices" take effect at once.
- **Sign-in hardening:** per-account lockout, failure limits per IP+email and per IP, and a database rate limiter
  ([lib/rate-limit.ts](lib/rate-limit.ts)). Reset tokens are hashed and single use.
  CAPTCHA is in [lib/captcha.ts](lib/captcha.ts).
- **Connector OAuth state** ([lib/oauth-state.ts](lib/oauth-state.ts)): only a hash is stored. State expires after
  10 minutes, is single use, and is bound to the provider, user and workspace.
- **MFA** ([lib/mfa.ts](lib/mfa.ts)): TOTP with an encrypted secret, 10 hashed recovery codes and replay protection.
  A workspace can require it.
- **SSO** ([lib/sso/](lib/sso)): OIDC (PKCE, nonce, JWKS validation) and SAML 2.0, SP-initiated only. Noviant trusts an IdP
  only for the workspace's DNS-verified domains. Users can be created on first sign-in (JIT), and enforcement
  allows break-glass admins.
- **SCIM 2.0** ([app/api/scim/v2](app/api/scim/v2)): Users and Groups (Groups become Teams), hashed bearer tokens.

### Multiple workspaces ([24](learning/24-enterprise-identity.md))

One person can belong to many workspaces through `memberships` ([lib/memberships.ts](lib/memberships.ts)). The active
workspace is `sessions.workspace_id`. `auth()` swaps in that membership's role, so `user.workspaceId` always means
the active workspace. Switching workspaces re-issues the session.

### Data access and document ACLs ([11](learning/11-data-access.md), [23](learning/23-document-acl.md), [51](learning/51-platform-integration.md))

- **Permissions** are in [lib/rbac.ts](lib/rbac.ts). Examples: `sources:read`, `sources:manage` (manage but not read),
  the opt-in `sources:read_all`, `settings:manage`, `audit:read`, `billing:manage`, and the feature permissions
  `workflows:manage|run|approve` and `memory:manage`.
- **Source visibility** ([lib/source-visibility.ts](lib/source-visibility.ts)) is `everyone`, `roles` or `private`.
  Personal types (Gmail, calendars, Outlook, WhatsApp) default to private.
- **Document ACLs** ([lib/document-access.ts](lib/document-access.ts)): a document is readable when its source is
  readable AND it is not `restricted`, or the reader connected the source, or a `document_access` row matches one of
  the reader's principals. Principals are emails, domains, tool accounts from `external_identities`, and group
  membership through `external_group_members`.
- Each connector mirrors its tool's permissions, and **never wider than proven**: if a permission can't be read, the
  document falls back to owner-only. The filter runs in SQL before `ORDER BY … LIMIT`.
- API keys and Teams channel answers act with **no** principals. They see only workspace-public content.

### Ingestion pipeline, job queue and events ([12](learning/12-jobs-pipeline.md))

- **Job queue** ([lib/jobs/queue.ts](lib/jobs/queue.ts)) is the `jobs` table.
  - Runners claim jobs with `FOR UPDATE SKIP LOCKED`. Retries back off exponentially.
  - A `dedupeKey` is held only while the job is active, so each source has one sync at a time.
  - `RescheduleJobError` and `PermanentJobError` let a handler try later or fail at once.
- **Job runners** all call `runCron()`:
  - [`/api/cron/run`](app/api/cron/run/route.ts), with `Bearer CRON_SECRET`, called by Vercel Cron or Supabase pg_cron;
  - the Docker [worker](workers/index.ts);
  - Next `after()`, which starts manual syncs and bot answers right after the response.
- **The connector contract:** `ConnectorSync(sourceId, { runId, trigger, hint })`.
  - The job handler owns the `SyncRun`.
  - Connectors write only through [modules/sources/pipeline.ts](modules/sources/pipeline.ts) (`upsertDocument`,
    `deleteDocuments`, `purgeUnseen`), passing `access` on every upsert.
  - The pipeline skips unchanged content by hash, chunks it ([modules/ai/chunker.ts](modules/ai/chunker.ts), about 400
    tokens per chunk), embeds in batches with OpenAI `text-embedding-3-small` (1536 dimensions,
    [lib/embeddings.ts](lib/embeddings.ts)) and replaces the chunks in one transaction.
- **Keeping sources current:**
  - Incremental cursors are kept in `Source.syncCursor`.
  - A 200 s time budget lets long syncs continue in follow-up jobs.
  - Webhooks queue debounced, hinted syncs. Webhook routes live in [app/api/webhooks/](app/api/webhooks).
- **Events** ([lib/events.ts](lib/events.ts)): `source.synced`, `memory.created`, `insight.created`, `approval.decided`,
  `workflow.completed`, `chat.feedback` and `document.deleted`. Each event is dispatched as an `events.dispatch` job.
  Memory extraction, project matching, insights and workflow event triggers all hang off these events.

### Retrieval ([14](learning/14-retrieval-ai.md))

[lib/retrieval/hybrid.ts](lib/retrieval/hybrid.ts) works in these steps:

1. Three retrievers run in parallel inside the caller's ACL scope:
   - pgvector cosine over HNSW (`hnsw.ef_search = 200`);
   - Postgres full-text (`to_tsvector('english', content)`, ranked with `ts_rank_cd`);
   - exact identifiers through a pg_trgm `ILIKE`.
2. Reciprocal Rank Fusion (k = 60) merges the three lists.
3. An adaptive eligibility cutoff decides which chunks are good enough.
4. Claude Haiku reranks the results when the budget allows.
5. A feedback boost (0.85 to 1.15) is applied from answer ratings.
6. MMR adds diversity, with a cap on chunks per document.

Follow-up questions are rewritten into standalone queries first ([rewrite.ts](lib/retrieval/rewrite.ts)). Workspace
memory is searched with the same query embedding ([lib/memory/search.ts](lib/memory/search.ts)). The indexes live in
[prisma/sql/020_search.sql](prisma/sql/020_search.sql).

### LLM usage, budgets and prompt safety ([14](learning/14-retrieval-ai.md), [31](learning/31-memory-insights.md))

- **Models:** answers default to `claude-opus-5-5` (Haiku can be chosen). Rewrite, rerank and memory triage use
  `claude-haiku-5-5`. Memory extraction and insights use `CORELY_MEMORY_MODEL`. Prices are in
  [lib/llm-models.ts](lib/llm-models.ts).
- **Usage:** every call writes `llm_usage` ([lib/usage.ts](lib/usage.ts)).
- **Spending limits:**
  - `checkBudget` enforces the workspace's `llmMonthlyBudgetUsd`. The plan's monthly AI allowance is a second
    limit, and the lower one wins.
  - When the budget is used up, `/api/ask` returns 402.
  - Memory and insights have their own monthly caps.
- **Prompt safety** ([lib/prompt-safety.ts](lib/prompt-safety.ts)):
  - sources sit in `<source id=n>` blocks whose tags can't be forged;
  - instruction-like text is neutralised and links to non-source hosts are defanged;
  - memories carry trust labels;
  - a streaming output filter checks the answer as it is written.
- **Citations** ([citations.ts](lib/retrieval/citations.ts)): after streaming, invalid `[n]` markers are removed and
  quotes are checked against the cited source.
- **Logs and spans** never contain prompt or answer text.

### Workflows, actions, approvals and idempotency ([30](learning/30-workflows.md), [51](learning/51-platform-integration.md))

- **Engine** ([lib/workflows/engine.ts](lib/workflows/engine.ts)):
  - A workflow is a trigger (manual, cron with an IANA time zone, or an event) plus ordered steps.
  - Each run is executed by the `workflows.run` job, and every step is validated against the action's zod schema.
  - Runs are capped per workspace (25 active, 500 a day).
  - Loop protection stops chains at depth 3.
- **Action registry** ([lib/actions/registry.ts](lib/actions/registry.ts)): one file per provider in
  [lib/actions/providers/](lib/actions/providers). Providers include Noviant, email, Slack, Linear, Jira, Confluence,
  HubSpot, Salesforce, Outlook, Teams, Zendesk, Intercom, WhatsApp, Asana and HTTP. The HTTP action goes through an SSRF
  guard ([ssrf.ts](lib/actions/ssrf.ts)) with a host allow-list.
- **Who a workflow acts as:** it runs as its owner. Whoever changes its trigger or steps becomes the owner.
- **Approvals** ([approvals.ts](lib/workflows/approvals.ts)):
  - External steps need an approval. Turning approval off requires `settings:manage`.
  - Agentic Ask offers `propose_<action>` tools. Only the asker can approve a proposal.
- **At most once** ([idempotency.ts](lib/actions/idempotency.ts)):
  - The engine records the attempt before calling the tool.
  - Idempotent actions re-run with the same key.
  - Anything else becomes `needs_attention` ("check in <tool> whether this happened") instead of running twice.
  - Writes are retried only on 429 or 503.

### Billing limits ([26](learning/26-billing.md))

- **Plans** live in [lib/billing/plans.ts](lib/billing/plans.ts): Free, Team, Business and Enterprise.
  - A new workspace gets a 14-day Team trial with 5 seats.
  - The file is browser-safe, so the pricing page and the server use the same numbers.
- **Limits:** `assertWithinLimit()` ([limits.ts](lib/billing/limits.ts)) throws `LimitExceededError`, and the route
  answers 402.
  - A past-due workspace gets a 7-day grace period, then becomes read-only.
- **Stripe** ([app/api/billing/](app/api/billing)):
  - routes for Checkout and the Customer Portal;
  - the webhook re-fetches the subscription and is idempotent through the `billing_events` table;
  - a daily `billing.reconcile` job re-syncs every subscription.
- `BILLING_ENFORCEMENT=off` turns limits off for self-hosting.

### Audit log and compliance ([25](learning/25-compliance-api.md))

- **Audit hash chain:** [lib/audit.ts](lib/audit.ts) `logAudit` writes `hash = sha256(prevHash + canonicalJson(row))` per
  workspace, under an advisory lock. Settings → Audit log has a "Verify integrity" check (`POST /api/audit-logs/verify`).
  - Erasure blanks a row's actor fields; verification then checks an actor digest instead, so the chain stays valid.
  - When retention purges old rows, it records an anchor event where the chain restarts.
- **Retention:** a nightly `retention.sweep` job ([lib/compliance/](lib/compliance)).
- **Exports:** built as ZIP files and stored in the Supabase bucket `exports`, or in the database up to 8 MB.
- **Erasure and deletion:** user erasure, and workspace deletion with a 30-day purge.

### Public API v1 ([25](learning/25-compliance-api.md))

- **Endpoints:** [app/api/v1](app/api/v1) offers `POST /ask`, `POST /search`, `GET /documents[/:id]`, `GET /sources`
  and a public `GET /openapi.json`.
- **Keys** ([lib/api-auth.ts](lib/api-auth.ts)):
  - format `ck_live_` + 40 characters; only a sha256 hash is stored;
  - scopes, expiry and revocation; created by people with `apikeys:manage`;
  - rate-limited per minute.
- **What a key can read:** a key never acts as a person. It reads only sources visible to everyone, and never
  restricted documents.

### Secrets at rest ([13](learning/13-platform-hardening.md))

- **Connector tokens and other stored secrets** (webhook secrets, MFA secrets, OIDC client secrets) are encrypted with
  AES-256-GCM in the format `v2:<keyId>:…` ([lib/crypto.ts](lib/crypto.ts)).
- **Keys** come from the `ENCRYPTION_KEYS` keyring. [scripts/rotate-encryption.ts](scripts/rotate-encryption.ts)
  rotates them.
- **API responses** never include secret config keys ([public-config.ts](app/api/sources/public-config.ts)).

## 4. Data model and database rules

Schema: [prisma/schema.prisma](prisma/schema.prisma) (40 models; table names in `@@map`). Main groups:

| Group | Tables |
|---|---|
| Tenancy and identity | `workspaces`, `workspace_roles`, `users`, `memberships`, `sessions`, `oauth_states`, `rate_limits`, `sso_connections`, `verified_domains`, `scim_tokens`, `external_identities`, `api_keys` |
| Knowledge | `sources` (encrypted tokens, `config`, `sync_cursor`), `documents` (`acl_mode`, `index_status`, `feedback_score`), `document_chunks` (`vector(1536)`, `embedding_model`), `document_access`, `external_group_members`, `sync_runs`, `jobs` |
| Ask | `chat_sessions` (owner, visibility, `channel` web/slack/teams), `chat_messages`, `llm_usage` |
| Memory and insights | `org_memories` (`topic`, `status`, `superseded_by`, embedding, `edited_by_id`), `memory_snapshots`, `insights`, `dashboard_insights`, `dashboard_actions` |
| Projects and teams | `projects`, `project_source_links`, `document_projects`, `teams` |
| Workflows | `workflows`, `workflow_activities`, `workflow_runs`, `workflow_run_steps`, `approvals` |
| Compliance and notifications | `audit_logs` (hash chain), `data_exports`, `notifications`, `notification_reads` |
| SQL-only | `billing_events` ([032_billing.sql](prisma/sql/032_billing.sql)) |

**Database rules** ([15](learning/15-db-sync.md)):

- **Never run `prisma db push`.** The npm script refuses on purpose. It drops every index Prisma doesn't know about,
  including the HNSW vector index, the full-text and trigram GIN indexes, partial indexes, RLS and the hardened
  `match_chunks()`.
- **Use `npm run db:sync`** ([scripts/db-sync.sh](scripts/db-sync.sh)).
  - It applies `prisma migrate diff` with every `DROP INDEX` removed, then every idempotent file in
    [prisma/sql/](prisma/sql) in order.
  - It skips files marked `NOT APPLIED AUTOMATICALLY` ([011_pg_cron.sql](prisma/sql/011_pg_cron.sql)).
  - `--dry-run` prints the SQL it would run.
- **SQL that Prisma can't express goes in a new `prisma/sql/NNN_area.sql`.** Make it idempotent and enable RLS on every
  new table: [001_hardening.sql](prisma/sql/001_hardening.sql) runs first, so it can't cover tables made later.
- **Embedding columns are `Unsupported("vector(1536)")` with no Prisma index.** A btree index can't hold a
  1536-dimension vector.
- **RLS is on with no policies** ([03](learning/03-supabase-rls.md)). The app uses the table owner and the service role.
  The public anon and authenticated keys can read nothing.
- **Times are UTC.** `timestamp without time zone` columns hold UTC, so raw SQL compares with `timezone('utc', now())`.
- **How production was migrated** (Supabase project `gokycdqcfvczsdjsnwqr`, 2026-11-30;
  [STATUS.md](learning/coordination/STATUS.md)):
  - named migrations `corely_000_extensions` (pg_trgm in `extensions`);
  - then `corely_001_schema_waves_1_to_4` (the diff from baseline 31478bb, with no drops);
  - then one `corely_sql_<file>` per file in `prisma/sql/`, except `011_pg_cron`.
  - It was rehearsed first on a local copy of the production schema.
  - Later changes follow the same pattern: a schema diff plus the new SQL files, recorded as named Supabase migrations.

## 5. Design system

Sources: [learning/coordination/design-brief.md](learning/coordination/design-brief.md) and
[learning/60-design-foundation.md](learning/60-design-foundation.md). Tokens and classes:
[app/globals.css](app/globals.css). Shell: [shell.css](app/dashboard/components/shell.css).

**Principles.** The look should say calm, precise, trustworthy and premium (Linear, Vercel and Attio level polish).
The SaaS polish rules (one KPI strip per page, one solid primary per view, quiet tables with hover actions, colour only
for status) are in [66](learning/66-saas-polish.md) and [polish.css](app/dashboard/components/polish.css).

- One brand: deep violet `#6D28D9` (primary) with sky `#0EA5E9` (secondary, used sparingly for gradients, glows
  and the second chart series; never text on its own). Never hard-code a brand hex anywhere; see "Changing the brand colours" below.
- Visual effects are kept for a few moments.
- Data stays honest: no fake numbers and no motion on data that is still loading.
- Visual changes keep behaviour, data, API calls and permissions identical.
- No new npm packages. Patterns from React Bits, UIBrik and UIArc are re-implemented in `components/ui/fx` with
  framer-motion or CSS. Nothing is copied wholesale.

**Tokens.** Components use tokens and never raw hex. Neutral tokens live in [app/globals.css](app/globals.css); brand
tokens are generated into [app/theme.css](app/theme.css) and mapped onto the older names (`--accent-*`, `--primary`,
`--focus-ring`, `--logo-*`, `--glow-*`) by globals.css. Values below are for the current brand.

| Token | Light | Dark |
|---|---|---|
| `--canvas` | `#F7F7F8` (off-white so cards lift) | `#0B0B0D` |
| `--surface` | `#FFFFFF` | `#131316` |
| `--hairline` | `#E7E7EA` | `#232329` |
| `--text-secondary` / `--text-tertiary` | `#525252` / `#68686D` | `#C9C9D1` / `#A1A1AA` |
| `--accent-fill` → `--brand` | `#6D28D9` | `#7E42F0` |
| `--accent-text` → `--brand-text` (brand-coloured text, ≥ 4.5:1 on canvas) | `#6D28D9` | `#C4B7FF` |
| `--accent-soft` → `--brand-soft` (selected tint) | `#F7F5FF` | violet at 16% |
| `--focus-ring` → `--brand-ring` | `#6D28D9` | `#8C56FF` |

Also in the token file:

- surfaces `--surface-raised` and `--surface-sunken`;
- radii `--radius-xs…2xl` (cards use `--radius-lg`, 14 px);
- shadows `--shadow-xs/sm/md/lg`;
- effect colours (`--spotlight`, `--glow-*`, `--aurora-*`, `--gradient-brand`, `--skeleton-*`);
- motion (`--ease-out`, `--dur-fast` 150 ms, `--dur` 200 ms).

Older names (`--db-*`, `--accent-*`, `ui-*`) still work. Tailwind mirrors the tokens as `shadow-elev-*`,
`rounded-card` and `rounded-hero`, `bg-surface-raised` and `bg-surface-sunken`, and `text-section` and `text-meta`.

**Changing the brand colours.** The brand lives in exactly one file, [brand.config.ts](brand.config.ts)
(`primary`, `secondary`).

1. Edit it, or run `npm run theme -- --primary "#hex" --secondary "#hex"` (plain `npm run theme` regenerates from the
   file; `--no-icons` skips the images). The script is [scripts/theme.ts](scripts/theme.ts).
2. It rewrites [app/theme.css](app/theme.css) through [lib/theme/build-theme.ts](lib/theme/build-theme.ts):
   - OKLCH shade scales `--brand-50…950` and `--brand-alt-50…950` ([lib/theme/color.ts](lib/theme/color.ts));
   - light (`:root`) and dark (`.dark`) tokens: `--brand`, `--brand-hover`, `--brand-fg` (white or near-black,
     whichever reads better on the fill), `--brand-text` (darkened or lightened until it passes 4.5:1 on the surface
     and the canvas), `--brand-soft`, `--brand-wash`, `--brand-border`, `--brand-ring`, `--brand-hsl` (for
     Tailwind/shadcn `hsl(var(--primary))`), `--brand-logo-a/b`, and the same set for `--brand-alt`.
3. It redraws the logo mark and app icons (`public/logo.png`, `public/icon-192.png`, `public/icon-512.png`,
   `public/icon-maskable.png`, `app/icon.png`) with the preinstalled Playwright Chromium. Without Chromium the CSS is
   still written.
4. [lib/theme/theme.test.ts](lib/theme/theme.test.ts) fails if `app/theme.css` is out of date with brand.config.ts, so
   commit the regenerated files together.
5. Places that can't read CSS variables (email HTML in [lib/email.ts](lib/email.ts) and the invite emails, the web app
   [manifest](app/manifest.ts), the server-rendered WhatsApp connect page) import plain values from
   [lib/theme/brand-tokens.ts](lib/theme/brand-tokens.ts) (`brandLight`, `brandDark`), built with the same maths.

**Type scale** (Geist). Numbers use `.tabular`.

| Class | Use |
|---|---|
| `.type-title` | Page title, 26 px / 600, letter spacing -0.02em |
| `.type-section` | Section title, 15 px / 600 |
| (body) | 14 px |
| `.type-meta` | 12.5 px, `--text-tertiary` |
| `.type-eyebrow` | Small label above a title |
| `.type-display` | Hero headline |

**Components.**

- [`PageHeader`](components/ui/page-header.tsx) takes `title`, `description`, `eyebrow`, `breadcrumbs`, `icon`, `actions`
  (secondary buttons, then one primary) and `children` (a full-width row below, such as tabs).
- [`StatTile`](components/ui/stat-tile.tsx) takes `icon`, `well` (`accent|neutral|success|warning|muted`), `label`,
  `value` (counts up), `note`, `noteTone`, `href` and `loading`.
- [`components/ui/fx`](components/ui/fx):
  - `CountUp`;
  - `SpotlightCard` and `trackSpotlight`;
  - `GlowBorder` (once per page);
  - `AuroraBackground` (aurora, grid or both);
  - `ShimmerSkeleton`;
  - `GradientText`;
  - `AnimatedTabs` and `SegmentedControl`.
- Logic that tests need lives in JSX-free helpers ([fx-utils.ts](components/ui/fx/fx-utils.ts)).
- Shared building blocks: `Dialog`, `useConfirm`, `ErrorState`, `ListGroup`/`ListRow`, `apiFetch`
  ([lib/client-api.ts](lib/client-api.ts)) and sonner toasts.

**Desktop shell** (1025 px and wider).

- **Sidebar** ([Sidebar.tsx](app/dashboard/components/Sidebar.tsx)):
  - Grouped sections with small uppercase labels and 36 px items.
  - The active item gets the soft brand tint (`--accent-soft`), a brand-coloured icon and a 2-3 px left indicator. The tint glides between
    items through a framer-motion `layoutId`.
  - The workspace switcher card is at the top. Settings is pinned at the bottom, above the plan card and the user row.
  - The sidebar collapses to an icon rail.
- **Top bar** ([Topbar.tsx](app/dashboard/components/Topbar.tsx)):
  - 60 px tall and translucent, with a backdrop blur.
  - Search (Ctrl/⌘ K) on the left. Then a "New" menu, help, theme, alerts with a dot badge, and the profile.
  - The New menu offers the same items and permission checks as the phone's Create sheet. Deep links (`?add=1`,
    `?upload=1`, `?new=1`, `?invite=1`) work on every page.
- **Page layout:** pages sit on the canvas, centred at a maximum of 1360 px, with no outer card around the page
  (card-in-card looked boxed).
- **Cards** use `--surface`, a 1 px hairline and a 14-16 px radius. Shadows appear only on hover and overlays.

**Motion.**

- Subtle: 150-250 ms, ease-out.
- Effects are CSS-first. `GlowBorder` spins a conic gradient through `@property --fx-glow-angle`. The spotlight
  follows the pointer through CSS variables.
- Everything animated honours `prefers-reduced-motion`. framer-motion uses `useReducedMotion`, and the CSS has media
  queries that stop the glow, aurora, gradient text and shimmer.
- `CountUp` sets its final value before paint, so there is no flash of 0 and no hydration mismatch.

**Light and dark.** Both themes must look right. Dark mode is the `.dark` class tokens: a near-black, layered canvas
with each card one step lighter. Check 1440×900 and 390×844 in both themes.

**Phone shell** (1024 px and narrower). It lives in [app/dashboard/components/mobile/](app/dashboard/components/mobile) and
uses lessons from the Vyapar app ([02](learning/02-mobile-from-vyapar.md)).

- Phones get their own chrome: a frosted top bar, a floating capsule tab bar with a brand-coloured "+" Create sheet, pull to
  refresh and a Menu page. The desktop layout is never squeezed onto a phone.
- **Back closes pop-ups.** [lib/use-back-to-close.ts](lib/use-back-to-close.ts) pushes a history entry for each open
  sheet and handles `popstate` in the capture phase.
- Phones get lists, not tables. Settings and the Menu are grouped lists ([list-group.tsx](components/ui/list-group.tsx)).
- Bottom sheets replace dialogs. On touch devices a sheet focuses itself, not its first field, so the keyboard
  doesn't pop up.
- Inputs are 16 px so iOS doesn't zoom. Heights subtract the top bar and the safe area. Anything pinned to the bottom
  uses `--tabbar-space` and `.nav-follow`.
- The phone shell has a `TopBarActions` portal for page actions.

**Accessibility rules.**

- Text contrast is at least 4.5:1. Brand-coloured text uses `--accent-text` (generated to pass 4.5:1 in both themes).
- Focus rings are visible (`--focus-ring`).
- Hit targets are at least 32 px on desktop and 44 px on phones.
- Icon buttons have aria labels.
- Escape closes only the top dialog and yields to a menu that handled Escape itself.
- Screen-reader-only labels inside scrolling tables need a `position: relative` container.

## 6. Testing and local setup

The full details are under "Local environment" in [STATUS.md](learning/coordination/STATUS.md).

- **Postgres 16 with pgvector, on port 5433.**
  - Start it with `su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/postgresql/corely-qa -o '-p 5433 -k /tmp' start"`.
  - Database `corely` holds seeded QA data (login `admin@acme-qa.test` / `QaPassw0rd!`). Database `corely_test` is for
    tests. Never point tests at `corely`.
  - To rebuild after a container reset: `DATABASE_URL=… npm run db:sync`, then `scripts/qa/seed-qa.ts`.
- **Tests:**
  `TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test npx vitest run [paths]`.
  - Tests sit next to the code as `*.test.ts` or `*.test.tsx`. Vitest compiles TSX with the automatic runtime
    ([vitest.config.mts](vitest.config.mts)).
  - DB tests use `describeDb` from [lib/test-utils.ts](lib/test-utils.ts). Network calls and SDKs are mocked; tests
    never use real keys.
- **Checks:** `npm run typecheck`, `npm run lint`, and `next build` (or `npm run build`).
  - CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs lint, typecheck, vitest against
    `pgvector/pgvector:pg16`, a build, `npm audit` (report only) and gitleaks.
- **Dev server:** `DATABASE_URL=…/corely JWT_SECRET=… ENCRYPTION_KEY=… CRON_SECRET=… npx next dev -p 3200`.
  - Set `NEXT_PUBLIC_APP_URL=http://localhost:3200` to try connector OAuth locally.
  - Restart after `db:sync` or `prisma generate`: a stale Prisma client causes 500 errors.
- **Screenshots:** `node scripts/qa/shot.js <path> <out.png> [width] [light|dark]` (logs in as the seed admin).
- **Jobs by hand:** `curl -H "Authorization: Bearer $CRON_SECRET" localhost:3200/api/cron/run`, or `npm run worker`.
  - After an embedding model change, re-embed everything with `npx tsx scripts/reindex.ts --force --run`.

## 7. Where to read more

- [learning/README.md](learning/README.md) is the index of learning notes, one per area and wave. Each note has these
  sections: What we built, Decisions, Gotchas, How to test it, Still open.
- [docs/gap-analysis/](docs/gap-analysis) holds the original audit: gaps by ID (CON-*, AI-*, ENT-*, UI-*), 174 graded
  requirements and the UI build status.
- [learning/coordination/](learning/coordination) holds the build status, the agent and design briefs, and the wave plan.
- [docs/OWNER_CHECKLIST.md](docs/OWNER_CHECKLIST.md) lists everything only the owner can do: keys, OAuth apps,
  webhooks, scheduling, Stripe and decisions.
- [.env.example](.env.example) documents the core variables. The full list is in the owner checklist.
- [README.md](README.md) is the quick start.
