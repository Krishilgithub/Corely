# Noviant

Noviant connects a company's tools (Notion, Google Drive, Gmail, GitHub, Slack, Linear and file
uploads), indexes them, and answers questions with citations. Around that it keeps an org memory
(decisions, risks, milestones), groups knowledge by project and team, surfaces insights, and runs
workflows. Every workspace is isolated and every API route is permission-checked.

Production: https://noviant.krishilagrawal.dev (Vercel + Supabase Postgres).

## Architecture

```
Browser (Next.js App Router, React 19)
  │  /dashboard/*  pages          /api/*  route handlers (auth() / requirePermission())
  ▼
Next.js server ── lib/auth-server.ts, lib/rbac.ts      sessions, roles, permissions
  │             ── lib/retrieval/*                     hybrid search: pgvector + full text,
  │                                                    rank fusion, rerank, citation checks
  │             ── modules/sources/connectors/*        one connector per tool (OAuth tokens
  │                                                    encrypted with lib/crypto.ts)
  │             ── lib/jobs/*                          Postgres job queue: syncs, memory, digests
  │             ── lib/logger.ts, instrumentation.ts   JSON logs, optional OpenTelemetry
  ▼
Postgres (Supabase) + pgvector + pg_trgm   Prisma 7 schema in prisma/schema.prisma,
                                           extra SQL in prisma/sql/*.sql, RLS on every table
External: Anthropic (answers), OpenAI (embeddings), the connected tools' APIs, Resend (email)
```

- **Ingestion:** a connector pulls documents with the connecting user's token, `modules/sources/pipeline.ts`
  chunks and embeds them (`text-embedding-3-small`, 1536 dims) into `document_chunks`.
- **Jobs:** `/api/cron/run` (Vercel Cron or Supabase pg_cron), `npm run worker` (self-hosted) and the
  manual "Sync now" button all drain the same `jobs` table.
- **Ask:** `app/api/ask/route.ts` retrieves only from sources the user may see, then streams a cited
  answer from Claude.
- **Security model:** HTTP-only session cookie (JWT + server-side `sessions` row), per-route permission
  checks scoped by `workspaceId`, AES-256-GCM encryption of stored tokens with key rotation, RLS with no
  policies on every table so Supabase's public API cannot read data, structured logs that redact tokens,
  emails and prompt text. `app/api/route-auth.test.ts` fails CI if a route forgets its auth check.

Deeper reading: [`docs/`](docs/) (system design, ADRs, AI pipelines, [gap analysis](docs/gap-analysis/))
and [`learning/`](learning/) (what we built, decisions and gotchas, one file per area).

## Local setup

Requirements: Node 22, Postgres 15+ with the `vector` and `pg_trgm` extensions (e.g. the
`pgvector/pgvector:pg16` Docker image).

```bash
# 1. Database
docker run -d --name corely-db -p 5432:5432 -e POSTGRES_PASSWORD=postgres pgvector/pgvector:pg16
psql postgresql://postgres:postgres@localhost:5432/postgres -c 'CREATE DATABASE corely'
psql postgresql://postgres:postgres@localhost:5432/corely \
  -c 'CREATE EXTENSION IF NOT EXISTS vector' -c 'CREATE EXTENSION IF NOT EXISTS pg_trgm' \
  -c 'CREATE EXTENSION IF NOT EXISTS "uuid-ossp"'

# 2. Environment
cp .env.example .env.local      # then fill in DATABASE_URL, JWT_SECRET, ENCRYPTION_KEYS, API keys

# 3. Install, create the schema, add the SQL Prisma cannot express
npm ci
npm run db:sync                   # schema + prisma/sql/*.sql (never `prisma db push`: it drops SQL-managed indexes)

# 4. Run
npm run dev                       # http://localhost:3000
```

Sign up at `/signup` to create a workspace. Without `EMAIL_PROVIDER`/`RESEND_API_KEY`, emails (password
reset, invites) are printed to the server log in development instead of being sent.

## Environment variables

Every variable the code reads is listed, with comments, in [`.env.example`](.env.example). The ones you
need first:

| Variable | Why |
|---|---|
| `DATABASE_URL` | Postgres with pgvector |
| `JWT_SECRET` | Signs session cookies and OAuth state (required in production) |
| `ENCRYPTION_KEYS` | `keyId:base64key` list for stored OAuth tokens; first key encrypts |
| `ENCRYPTION_KEY` | Legacy passphrase; keep until `scripts/rotate-encryption.ts --apply` has run |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | Answers and embeddings |
| `NEXT_PUBLIC_APP_URL` | Public base URL for links and OAuth redirects |
| `CRON_SECRET` | Protects `/api/cron/run` |
| `EMAIL_PROVIDER`, `RESEND_API_KEY`, `EMAIL_FROM` | Transactional email (`resend`, `smtp` or `log`) |
| `<PROVIDER>_CLIENT_ID` / `_SECRET` | OAuth apps for each connector |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Optional tracing; prompts and answers are never exported |

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` / `build` / `start` | Next.js dev server, production build (runs `prisma generate`), serve |
| `npm run lint` / `npm run typecheck` | ESLint, `tsc --noEmit` |
| `npm test` / `npm run test:watch` | Vitest |
| `npm run worker` | Long-running job worker (Docker/self-hosting; Vercel uses `/api/cron/run`) |
| `npx tsx scripts/init-pgvector.ts` | Vector column, HNSW index and `match_chunks()` (idempotent) |
| `npx tsx scripts/reindex.ts [--force] [--run]` | Re-queue source syncs, optionally re-embedding everything |
| `npx tsx scripts/rotate-encryption.ts [--apply]` | Re-encrypt stored tokens with the active key (dry run by default) |
| `npx tsx scripts/add-projects.ts` | Add the Projects tables to an older database without `db push` |

## Tests

Tests live next to the code as `*.test.ts` and must not need network access or real keys.

```bash
npm test                                   # unit tests; DB tests are skipped without a database
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/corely_test \
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/corely_test npm test   # include DB tests
```

Use a separate, disposable database for DB tests (schema pushed as in setup step 3). CI
([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs lint, typecheck, all tests against a
pgvector service container, a production build with dummy env, a dependency audit and a secret scan on
every push and pull request.

## Deploy (Vercel + Supabase)

1. **Supabase:** create a project, enable the `vector` and `pg_trgm` extensions, then apply the schema
   from your machine: `DATABASE_URL=<direct connection string> npm run db:sync`. It applies the schema
   diff without dropping SQL-managed indexes, then every idempotent file in `prisma/sql/` in order
   (RLS, search indexes, HNSW vector index). Apply `011_pg_cron.sql` by hand once its secrets are set.
2. **Vercel:** import the repo, set every production variable from `.env.example` (use Supabase's pooled
   connection string for `DATABASE_URL`), set `NEXT_PUBLIC_APP_URL` to the production domain and
   register `<NEXT_PUBLIC_APP_URL>/api/sources/<provider>/callback` as the redirect URI in each OAuth app.
3. **Jobs:** `vercel.json` schedules `/api/cron/run`; set `CRON_SECRET`. On the Hobby plan crons run once
   a day, so use `prisma/sql/011_pg_cron.sql` to call it every 5 minutes from Supabase.
4. **Email:** verify the sending domain in Resend, set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM`.
5. **Check:** `GET /api/health` returns `200` with the version and database latency.

A `Dockerfile` and `docker-compose.yml` are also provided for self-hosting (web + worker + Redis).
