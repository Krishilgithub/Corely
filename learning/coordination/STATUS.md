# Build status and how to resume

Last updated: 2026-11-30. Branch: `claude/lucid-brown-fe5vnq` (pushed to GitHub). `master` is production
(https://corely.krishilagrawal.dev, Vercel); it was last updated by PR #2.

## Done and committed (each wave reviewed, tests passing)

| Wave | What | Learning notes |
|---|---|---|
| W0 | Gap analysis (`docs/gap-analysis/`), UI build, phone experience, deeper orange theme | 00–03 |
| W1 | Sessions, OAuth state, data access, Postgres job queue + ingestion pipeline, hardening/CI, hybrid retrieval | 10–15 |
| W2 | Google, Slack, Notion, GitHub, Linear connectors on the pipeline; document ACLs in retrieval; SSO/SCIM/MFA/multi-workspace; compliance + public API; Stripe billing | 20–26 |
| W3a | Workflow engine + approvals + agentic Ask; memory/insights/digests; Slack + Teams bots; integration fixes | 30–34 |

Supabase production project `gokycdqcfvczsdjsnwqr`: RLS enabled on all 22 original tables (migration
`enable_rls_on_all_public_tables`). No other production schema changes applied yet.

## In progress when this was written (Wave 3b, agents running)

Uncommitted work may be present in these paths; an auto-save commits it every 20 minutes as "WIP checkpoint".

| Agent | Area | Owns |
|---|---|---|
| D1 | Jira + Confluence | `modules/sources/connectors/{jira,confluence,atlassian-*}`, `app/api/sources/{jira,confluence,atlassian}`, `app/api/webhooks/atlassian`, `lib/actions/providers/atlassian.ts`, catalog/atlassian.ts, `lib/jobs/register/atlassian.ts`, learning/40 |
| D2 | HubSpot + Salesforce | `…/connectors/{hubspot,salesforce}*`, `app/api/sources/{hubspot,salesforce}`, webhooks, providers, catalog/crm.ts, register/crm.ts, learning/41 |
| D3 | Microsoft 365 (Outlook, OneDrive/SharePoint, Teams messages, Outlook Calendar) | `…/connectors/microsoft-*`, `app/api/sources/microsoft`, `app/api/webhooks/microsoft`, providers/microsoft.ts, catalog/microsoft.ts, register/microsoft.ts, learning/42 |
| D4 | WhatsApp Business, Zendesk, Intercom | `…/connectors/{whatsapp,zendesk,intercom}*`, routes, webhooks, providers, catalog/support-messaging.ts, register/support-messaging.ts, learning/43 |
| D5 | Asana, Dropbox, Box | `…/connectors/{asana,dropbox,box}*`, routes, webhooks, providers/asana.ts, catalog/work-files.ts, register/work-files.ts, learning/44 |
| M1 | Admin memory governance (see/edit/delete everything remembered, forget by source) | `app/api/memory`, `app/api/admin/memory`, `app/dashboard/memory`, `lib/memory`, `lib/rbac.ts` (memory:manage), `prisma/sql/090_memory_admin.sql`, learning/35 |

To resume an area in a new session: read `learning/coordination/agent-brief.md` (the rules every agent follows),
then the area's row above, `git log` for its last WIP checkpoint, and finish it. Run its tests against a local
`corely_test` database (see below), then commit it on its own.

## Still to do after Wave 3b

1. Integration: allowlist new webhook verification functions in `app/api/route-auth.test.ts` (e.g. the Dropbox GET
   challenge), `/api/usage` should count `bot` answers too, full test suite, `next build`, local QA of every screen.
2. Smaller open items: Google Groups principals (no group-membership table), Gmail push via Pub/Sub, very large
   first Drive sync beyond Vercel's 300 s (use the continuation-job pattern GitHub uses), idempotency keys for
   workflow actions after a worker crash, editing an Ask proposal before confirming, an OrgMemory.topic column,
   CAPTCHA on signup/forgot-password, extra Google calendars picker.
3. Desktop design pass (Vyapar desktop lessons + React Bits / UIBrik / UIArc), then `DESIGN.md`.
4. Production DB: generate the migration from the production baseline (`git show 31478bb:prisma/schema.prisma`)
   to the final schema with every `DROP INDEX` removed, plus every file in `prisma/sql/` (skip 011_pg_cron), and
   apply it to Supabase as named migrations (owner approved this).
5. Deploy: PR → `master`, verify the domain, screenshots for the owner (desktop + phone, light + dark).
6. Owner checklist (keys, OAuth apps and redirect URIs, Stripe, Supabase `exports` bucket, pg_cron, decisions):
   collected in the learning notes' "Still open / Needs from the owner" sections.

## Local environment

- Postgres 16 + pgvector on port 5433: `su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/postgresql/corely-qa -o '-p 5433 -k /tmp' start"`.
  Databases `corely` (seeded QA data, login admin@acme-qa.test / QaPassw0rd!) and `corely_test` (tests).
  Re-create with `npm run db:sync` + `scripts/qa/seed-qa.ts` if the container was reset.
- Tests: `TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=… npx vitest run`.
- Dev server: `DATABASE_URL=…/corely JWT_SECRET=… ENCRYPTION_KEY=… CRON_SECRET=… npx next dev -p 3200`;
  screenshots with `node scripts/qa/shot.js <path> <out.png> [width] [light|dark]` (uses the seeded login).
