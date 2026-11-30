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
| W3b | Jira + Confluence, HubSpot + Salesforce, Microsoft 365 (Outlook, OneDrive/SharePoint, Teams, Calendar), WhatsApp + Zendesk + Intercom, Asana + Dropbox + Box connectors; admin memory governance (M1) | 35, 40–44 |

Supabase production project `gokycdqcfvczsdjsnwqr`: RLS enabled on all 22 original tables (migration
`enable_rls_on_all_public_tables`). No other production schema changes applied yet.

## In progress: Wave 4 (integration), two agents in parallel

All feature waves are merged (1,178 tests passed before Wave 4). Uncommitted work may be present in
these paths.

| Agent | Area | Owns |
|---|---|---|
| W4A | Connectors + Sources UI follow-ups (e.g. Google Groups / group membership sync, Gmail push, large Drive syncs, calendars picker) | connectors and `app/dashboard/sources/**`; its learning note 50 |
| W4B | Platform integration items (done, awaiting review): group-shared documents in ACLs, permission labels, `/api/usage` counts bot answers, at-most-once workflow actions (`needs_attention`), editing Ask proposals, `OrgMemory.topic` column, Turnstile CAPTCHA, learning index | `lib/document-access.ts`, settings permission labels, `app/api/usage`, `lib/workflows` + `lib/actions` (idempotency), Ask proposal card, `lib/memory` (topic), auth forms + `lib/captcha.ts`, `prisma/sql/100_group_members.sql` + `101_memory_topic.sql`, learning/51 |

To resume an area in a new session: read `learning/coordination/agent-brief.md` (the rules every agent follows),
then the area's row above, `git log` for its last checkpoint, and finish it. Run its tests against a local
`corely_test` database (see below), then commit it on its own.

## Still to do after Wave 4

1. Integration: allowlist new webhook verification functions in `app/api/route-auth.test.ts` (e.g. the Dropbox GET
   challenge), full test suite, `next build`, local QA of every screen.
2. Done in Wave 4 (W4B, learning/51): group-shared documents in the ACL check (connectors still have to fill
   `external_group_members`), `/api/usage` counts bot answers, at-most-once workflow actions, editing an Ask
   proposal, the `OrgMemory.topic` column, CAPTCHA on signup/forgot-password/login. Being done by W4A:
   group membership sync, Gmail push via Pub/Sub, very large first Drive sync beyond Vercel's 300 s, extra
   Google calendars picker (see its note 50).
3. Desktop design pass (Vyapar desktop lessons + React Bits / UIBrik / UIArc), then `DESIGN.md`.
4. Production DB: generate the migration from the production baseline (`git show 31478bb:prisma/schema.prisma`)
   to the final schema with every `DROP INDEX` removed, plus every file in `prisma/sql/` (skip 011_pg_cron), and
   apply it to Supabase as named migrations (owner approved this).
5. Deploy: PR → `master`, verify the domain, screenshots for the owner (desktop + phone, light + dark).
6. Owner checklist (keys, OAuth apps and redirect URIs, Stripe, Supabase `exports` bucket, pg_cron, Turnstile keys, decisions):
   collected in the learning notes' "Still open / Needs from the owner" sections.

## Local environment

- Postgres 16 + pgvector on port 5433: `su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/postgresql/corely-qa -o '-p 5433 -k /tmp' start"`.
  Databases `corely` (seeded QA data, login admin@acme-qa.test / QaPassw0rd!) and `corely_test` (tests).
  Re-create with `npm run db:sync` + `scripts/qa/seed-qa.ts` if the container was reset.
- Tests: `TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=… npx vitest run`.
- Dev server: `DATABASE_URL=…/corely JWT_SECRET=… ENCRYPTION_KEY=… CRON_SECRET=… npx next dev -p 3200`;
  screenshots with `node scripts/qa/shot.js <path> <out.png> [width] [light|dark]` (uses the seeded login).
