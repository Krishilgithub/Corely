# Schema changes without losing SQL-managed indexes

## What we built
`scripts/db-sync.sh` (`npm run db:sync`): applies `prisma/schema.prisma` to `$DATABASE_URL` and then every idempotent file in `prisma/sql/` in order.

## Decisions
- **Some database objects can't live in the Prisma schema**: the HNSW vector index, full-text and trigram GIN indexes, partial indexes, RLS, the hardened `match_chunks()` function. They live in `prisma/sql/NNN_*.sql`, written to be safe to re-run.
- **`prisma db push` is banned** (the npm script now refuses). It makes the database match the schema exactly, so it drops every index it doesn't know about. On 2026-11-29 a dry run showed it would drop seven, including the vector index.
- `db:sync` takes `prisma migrate diff` (config datasource → schema), removes every `DROP INDEX`, applies the rest, then re-applies the SQL files. If an index really must go, drop it in a SQL file.
- Files with `NOT APPLIED AUTOMATICALLY` in their first lines (pg_cron setup that needs secrets) are skipped.

## Gotchas
- The original schema declared `@@index([embedding])`, which Postgres builds as a btree. A 1536-dim vector is about 6 KB and a btree row maxes out at 2704 bytes, so every real embedding insert would fail. Nobody noticed because local databases had no embeddings. The column is now `Unsupported("vector(1536)")` with no Prisma index; HNSW is created in `010_jobs.sql`.
- `scripts/init-pgvector.ts` recreates `match_chunks()`. It must set the same `search_path` and revoke the same grants as `001_hardening.sql`, or running it undoes the hardening.
- Prisma 7 removed `migrate diff --from-url`; use `--from-config-datasource` with `DATABASE_URL` set.

## How to test it
`DATABASE_URL=… scripts/db-sync.sh --dry-run` prints the SQL it would run; it should never contain `DROP INDEX`. Running it twice in a row should print "schema: already in sync".

## Still open
Production gets the same treatment at deploy time: the schema diff from the production baseline plus `prisma/sql/`, recorded as Supabase migrations.
