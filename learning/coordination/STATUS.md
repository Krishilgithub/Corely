# Build status and how to resume

Last updated: 2026-11-30 (after the design pass). Branch: `claude/lucid-brown-fe5vnq` (pushed to GitHub). `master` is production
(https://noviant.krishilagrawal.dev, Vercel); it was last updated by PR #2.

## Done and committed (each wave reviewed, tests passing)

| Wave | What | Learning notes |
|---|---|---|
| W0 | Gap analysis (`docs/gap-analysis/`), UI build, phone experience, deeper orange theme | 00–03 |
| W1 | Sessions, OAuth state, data access, Postgres job queue + ingestion pipeline, hardening/CI, hybrid retrieval | 10–15 |
| W2 | Google, Slack, Notion, GitHub, Linear connectors on the pipeline; document ACLs in retrieval; SSO/SCIM/MFA/multi-workspace; compliance + public API; Stripe billing | 20–26 |
| W3a | Workflow engine + approvals + agentic Ask; memory/insights/digests; Slack + Teams bots; integration fixes | 30–34 |
| W3b | Jira + Confluence, HubSpot + Salesforce, Microsoft 365 (Outlook, OneDrive/SharePoint, Teams, Calendar), WhatsApp + Zendesk + Intercom, Asana + Dropbox + Box connectors; admin memory governance (M1) | 35, 40–44 |
| W4 | Integration: group-shared documents, at-most-once workflow actions, Gmail push, big Drive syncs, every connector in the Sources UI, write-safe retries (429/503 only for POST/PATCH), memory topic column | 50, 51 |
| W5a | Design foundation: tokens, grouped sidebar, top bar with New menu, `components/ui/fx/*`, PageHeader, StatTile | 60 |

Supabase production project `gokycdqcfvczsdjsnwqr`: fully migrated on 2026-11-30. Named migrations
`corely_000_extensions` (pg_trgm in `extensions`), `corely_001_schema_waves_1_to_4` (diff from baseline 31478bb, no
drops), then `corely_sql_<file>` for every prisma/sql file except 011_pg_cron. Rehearsed first on a local copy of the
production schema with sample data (1,302 tests passed against it). Advisor: only "RLS enabled, no policy" (deny-all
by design) and `vector` in `public` (pre-existing).

| W5b | Page pass on every screen (Home, Ask Noviant, Sources, Memory, Insights, Projects, Teams, Automations, Approvals, Notifications, Settings, Profile, sign-in, public site); deep violet brand from `brand.config.ts` (`npm run theme`) | 61–65, DESIGN.md |

All waves are merged on `claude/lucid-brown-fe5vnq`: 1,350 tests pass, `tsc` and `eslint` are clean, `next build` succeeds.

## Next

1. Deploy: PR to `master` (Vercel builds production from `master`), then check https://noviant.krishilagrawal.dev.
2. Owner checklist: `docs/OWNER_CHECKLIST.md` (scheduler choice first: production runs background jobs once a day until pg_cron or Vercel Pro is set up).

## Local environment

- Postgres 16 + pgvector on port 5433: `su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/postgresql/corely-qa -o '-p 5433 -k /tmp' start"`.
  Databases `corely` (seeded QA data, login admin@acme-qa.test / QaPassw0rd!) and `corely_test` (tests).
  Re-create with `npm run db:sync` + `scripts/qa/seed-qa.ts` if the container was reset.
- Tests: `TEST_DATABASE_URL=postgresql://postgres@localhost:5433/corely_test DATABASE_URL=… npx vitest run`.
- Dev server: `DATABASE_URL=…/corely JWT_SECRET=… ENCRYPTION_KEY=… CRON_SECRET=… npx next dev -p 3200`;
  screenshots with `node scripts/qa/shot.js <path> <out.png> [width] [light|dark]` (uses the seeded login).
