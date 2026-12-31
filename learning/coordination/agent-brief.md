# Noviant implementation waves — shared brief for every agent (read fully before starting)

Repo: /home/user/Noviant — Next.js 15 App Router, React 19, TypeScript, Prisma 7 (Postgres + pgvector), deployed on
Vercel at https://noviant.krishilagrawal.dev with a Supabase Postgres database. Noviant connects a company's tools
(Notion, Google Drive, Gmail, GitHub, Slack, Linear today), indexes them, and answers questions with citations; it
also has org memory, projects, teams, insights, workflows and settings. The UI was just completed and made
mobile-friendly. We are now implementing EVERY remaining gap from `docs/gap-analysis/` (read the entries for your
IDs in IMPLEMENTATION_GAPS.md / FEATURE_GAPS.md — each has file:line evidence, what's required, and a fix).
Several agents work IN PARALLEL in the SAME working tree, each owning different files.

## Rules

1. **Stay in your lane.** Edit only the files/folders your prompt assigns (plus NEW files inside them, your own
   `*.test.ts` files, and your learning note). Anything else → "Needs from other areas" in your report.
   Never edit: `prisma/schema.prisma` (the schema for your wave is ALREADY in place — read it; if you truly need
   another column, say so in your report), `package.json`/lockfile (all deps are installed: @node-saml/node-saml,
   otplib, qrcode, stripe, jszip, exceljs, vitest, zod, jose, bcryptjs, @anthropic-ai/sdk, openai, googleapis,
   octokit, @notionhq/client, nodemailer, mammoth, pdf-parse…), `components/ui/*`, `app/globals.css`, `docs/**`
   (except nothing), other agents' files.
2. **No git writes** (no commit, stash, checkout, reset, clean). The coordinator commits after review.
3. **Keep every API route authenticated and workspace-scoped**: `auth()` / `requirePermission(...)` from
   `lib/auth-server.ts`, `where: { workspaceId }`, responses via `successResponse`/`errorResponse`
   (`lib/api-response.ts`). Never widen what a user can read. Never log secrets, tokens or prompt contents.
4. **Production-quality, not stubs.** Real implementations against the provider's documented API. Where a real
   credential is needed to run it (API keys, OAuth apps, IdP metadata, Stripe keys), read it from env vars, fail
   with a clear message when missing, and list the env var in your report. Never fake success.
5. **Honest UI.** If you add UI, use the existing design system (`ui-*` classes and tokens in `app/globals.css`,
   `components/ui/*`: Dialog, useConfirm, ErrorState, Switch, ListGroup/ListRow, apiFetch, sonner toasts), keep the
   phone layout working (≤1024px: `useIsCompact`, sheets), and don't show features that don't work.
6. Public base URL: `appUrl(path)` from `lib/app-url.ts` (defaults to https://noviant.krishilagrawal.dev). Never
   hardcode hosts.

## Tests (required)

- Vitest: `npx vitest run <your paths>`. Put tests next to code as `*.test.ts`. Mock network/SDKs; no real keys.
- DB tests: use `describeDb` from `lib/test-utils.ts` and run with
  `TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=postgresql://postgres@localhost:5433/corely_test npx vitest run <paths>`.
  The `corely_test` DB has the current schema pushed; create your own rows and clean them up (use unique ids/emails).
  NEVER point tests at the `corely` DB (it holds seeded QA data used by others).
- Cover the security-relevant behaviour you add (auth/permission denials, scoping, signature checks, edge cases).

## Environment

- Local Postgres (pgvector, pg_trgm): `postgresql://postgres@localhost:5433/corely` (seeded QA data: admin login
  admin@acme-qa.test / QaPassw0rd!) and `.../corely_test` for tests. `psql -h /tmp -p 5433 -U postgres -d <db>`.
- If you need extra SQL that Prisma can't express (indexes, functions), put it in a NEW file
  `prisma/sql/<NNN>_<area>.sql` (idempotent: IF NOT EXISTS / CREATE OR REPLACE) and apply it locally to both DBs with
  psql. The coordinator turns these into migrations.
- A shared dev server may be running at http://localhost:3200 (hot reload, logged-in screenshots via
  `node /tmp/claude-0/-home-user-Noviant/9b559eb7-49c3-5d1a-8cfb-da5857165dc6/scratchpad/shot.js <path> <out.png> [width] [light|dark]`
  run from that scratchpad dir). Don't start/stop servers and don't run `next build`.

## Learning note (required)

Write `learning/<NN>-<area>.md` (your prompt gives the name) with the headings in `learning/README.md`:
What we built · Decisions · Gotchas · How to test it · Still open (especially what needs the owner: keys, accounts,
OAuth app registration, DNS, decisions). Concrete, short, linking to files.

## Finish

`npx tsc --noEmit -p .`, `npx eslint <your paths>` and your vitest files must pass (ignore errors in files you don't
own; re-run at the end). Final report (≤300 words): gap IDs closed, what changed per file, new env vars, SQL files,
tests added (and their pass status), anything left and why, "Needs from other areas", and "Needs from the owner".

---

## Wave 2 contracts (read in addition to the above)

Wave 1 is merged (sessions, OAuth state, data access, job queue + ingestion pipeline, hardening, hybrid retrieval).
The Wave 2 schema is ALREADY applied (Membership, SsoConnection, VerifiedDomain, ScimToken, User MFA fields,
ExternalIdentity, DocumentAccess + Document.aclMode, DataExport, ApiKey scopes, Workspace billing/lifecycle fields).

- **Database changes:** NEVER run `prisma db push` (it drops SQL-managed indexes). To apply SQL you add, put it in
  `prisma/sql/NNN_area.sql` (idempotent) and run `DATABASE_URL=… npm run db:sync` for both local DBs.
- **Ingestion:** connectors write ONLY through `modules/sources/pipeline.ts` (`upsertDocument`, `deleteDocuments`,
  `purgeUnseen`, `applyDocumentAccess`). A connector is `ConnectorSync = (sourceId, { runId, trigger, hint }) =>
  Promise<ConnectorSyncResult | void>` (lib/jobs/connectors.ts) — the job handler owns the SyncRun, the connector must
  not call startSyncRun/finishSyncRun. Pass `access` on every upsert (see the AccessPrincipal docs in pipeline.ts).
  Use `withRetry`/`fetchWithRetry` from lib/retry.ts for provider calls. Store provider cursors in `Source.syncCursor`.
  Full listings call `purgeUnseen`; incremental runs call `deleteDocuments` for removed items.
- **Callbacks queue the first sync** with `enqueueSourceSync(source, "connect")` from lib/jobs/source-sync.ts (no
  inline syncing). Connect routes keep A1's `beginOAuthConnect`/`verifyOAuthCallback` from lib/oauth-state.ts and call
  `await assertWithinLimit(workspaceId, "sources")` (lib/billing/limits.ts) before creating a source; map
  `LimitExceededError` to a redirect `?error=plan_limit`.
- **External identities:** when a user connects a tool, upsert an `ExternalIdentity` (provider, provider user id,
  email) for them — this is how restricted documents are matched to Noviant users.
- **Audit:** call `logAudit(...)` from lib/audit.ts for security/data actions in routes you own.
- **Jobs:** register your job handlers in your own file `lib/jobs/register/<area>.ts` (already created and wired).
- **Webhooks:** verify signatures with timing-safe comparison, respond within a second, enqueue work.
- Sources UI catalog (`app/dashboard/sources/components/catalog.ts`) and `components/ui/source-logo.tsx` are owned by
  agent B1 in this wave (others: list catalog changes under "Needs from other areas").

---

## Wave 3 contracts (read in addition to the above)

Waves 1–2 are merged: sessions/SSO/SCIM/MFA/memberships (active workspace = auth().workspace), per-source visibility
and per-document ACLs enforced in retrieval (lib/document-access.ts, lib/retrieval), Postgres job queue, ingestion
pipeline, connectors for Google/Slack/Notion/GitHub/Linear on the pipeline, billing limits (lib/billing/limits.ts),
tamper-evident audit (lib/audit.ts logAudit), public API v1. 668 tests pass. The Wave 3 schema is ALREADY applied
(WorkflowRun, WorkflowRunStep, Approval, Insight, Workflow.trigger/definition/enabled/nextRunAt, OrgMemory
authorId/status/visibility/embedding, MemorySnapshot content, ChatSession.channel/externalThreadId,
Document.feedbackScore).

- **Events:** `lib/events.ts` — `emitEvent(type, payload, { workspaceId })` queues a dispatch job;
  `registerEventHandler(type, name, handler)` in your `lib/jobs/register/<area>.ts`. The pipeline already emits
  `source.synced` { sourceId, runId, startedAt, added, updated, deleted } (changed docs = that source's documents with
  indexedAt >= startedAt). Emit the other documented events from your own code where they happen.
- **LLM calls:** go through lib/anthropic.ts with `recordLlmUsage` + `checkBudget` (lib/usage.ts); retrieved content
  goes through lib/prompt-safety.ts; retrieval through lib/retrieval with the caller's access scope
  (resolveRetrievalScope) — never bypass document ACLs, including in background jobs (act as the workflow owner or
  restrict to everyone-visible, non-restricted content and say so).
- **Never act in an external tool without an Approval** unless a workspace admin explicitly marked that workflow
  step as auto-approved; write actions need the provider's write scopes (document scope changes in your learning
  note — existing connections must reconnect).

---

## Wave 3b contracts (new connectors)

Wave 3a is merged: workflow engine + action registry + approvals (lib/workflows, lib/actions), memory/insights/digests,
Slack/Teams bots. 881 tests pass. Slots for your connectors ALREADY exist — fill them in, don't rename them:
- `modules/sources/connectors/<type>.ts` exports `sync<Type>` (ConnectorSync) — replace the placeholder. Registered in
  lib/jobs/connectors.ts (don't edit that file).
- `app/dashboard/sources/components/catalog/<area>.ts` — add your Connector entries ONLY when the connector really
  works end to end (the roadmap list hides them automatically once present). Connector fields: type, name, category,
  description, connectPath (/api/sources/<provider>/connect), reconnectUpdatesInPlace.
- `lib/actions/providers/<provider>.ts` — export your write actions (typed, zod schema, requiresApproval true,
  run(ctx,input)); see lib/actions/providers/slack.ts and linear.ts for the exact shape and how they read the
  workspace's source token. Already wired into the registry.
- `lib/jobs/register/<area>.ts` — your job/event handlers (already wired).
- Logos: neutral glyphs already exist in components/ui/source-logo.tsx for every new type (don't edit it).
- OAuth: follow app/api/sources/github/{connect,callback} (beginOAuthConnect/verifyOAuthCallback from lib/oauth-state,
  assertWithinLimit("sources"), ExternalIdentity upsert, logAudit, enqueueSourceSync "connect", ?connected=/?error=).
  Redirect URIs: `${appUrl()}/api/sources/<provider>/callback`. Store tokens with lib/crypto encrypt; refresh tokens
  persisted on refresh. Webhooks: app/api/webhooks/<provider>/route.ts with signature verification (add the
  verification function name to your report so the coordinator can allowlist it in app/api/route-auth.test.ts).
- Every document upsert passes `access` mirroring the tool's permissions as closely as the API allows; document the
  mapping in your learning note.
- Write scopes for actions must be requested at connect time; list them for the owner.
