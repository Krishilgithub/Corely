# 12 · Background jobs, scheduled sync and the ingestion pipeline

Wave 1, agent A3. Closes CON-04, CON-07, CON-12, CON-15, AI-11, ENT-25 and the infrastructure half of CON-05.

## What we built

- **Postgres job queue** ([`lib/jobs/queue.ts`](../lib/jobs/queue.ts)) on the `Job` model: `enqueue(type, payload, { runAt, dedupeKey, workspaceId, maxAttempts })`, claim with `FOR UPDATE SKIP LOCKED`, lock heartbeat every 30 s, exponential backoff with jitter (30 s base, 1 h cap), `dead` after `maxAttempts`, `failed` for `PermanentJobError`, `RescheduleJobError` (try later without spending an attempt), stuck-lock recovery, `runDueJobs({ budgetMs, workerId })`, `runJobById`. Handler registry in [`lib/jobs/registry.ts`](../lib/jobs/registry.ts); built-in handlers registered in [`lib/jobs/handlers.ts`](../lib/jobs/handlers.ts).
- **Handlers**: `source.sync` ([`lib/jobs/source-sync.ts`](../lib/jobs/source-sync.ts)) wraps the connector in a `SyncRun`; `scheduler.tick` and `jobs.cleanup` ([`lib/jobs/scheduler.ts`](../lib/jobs/scheduler.ts)); `projects.refresh` (the old after-sync project tagging + memory extraction, now deduped per workspace).
- **Runners**, all calling `runCron()` from [`lib/jobs/index.ts`](../lib/jobs/index.ts): [`app/api/cron/run`](../app/api/cron/run/route.ts) (Bearer `CRON_SECRET`), [`workers/index.ts`](../workers/index.ts) (loop for Docker), and the sync route, which starts a just-queued manual sync with Next `after()`.
- **Pipeline** ([`modules/sources/pipeline.ts`](../modules/sources/pipeline.ts)): hash-skip, chunk, batch-embed, replace chunks in one Prisma transaction with raw `::vector` inserts, `indexStatus`/`indexError`, `lastSeenAt`, run stats, `purgeUnseen`, `deleteDocuments`, `deleteDocumentById`, `finishSyncRun`.
- **Embeddings** ([`lib/embeddings.ts`](../lib/embeddings.ts)): one model (`EMBEDDING_MODEL`), batched, no fallback, clear `EmbeddingConfigError`, retries via [`lib/retry.ts`](../lib/retry.ts), usage in `llm_usage` (feature `embedding`).
- **Retry helper** [`lib/retry.ts`](../lib/retry.ts): `withRetry`, `fetchWithRetry`, `isTransientError`, `retryAfterMs` (honours `Retry-After` / `retry-after-ms`).
- **Routes**: `POST /api/sources/[id]/sync` queues a deduped job (202, or 200 + `deduped`), `status` adds the latest run and the active job, `history` lists real `SyncRun` rows newest first with `?limit=&cursor=`. Access: status/history need visibility of the source, sync needs `sources:write` + manage rights (`getSourceForUser`, lib/source-access.ts).
- **Webhooks**: [`drive`](../app/api/webhooks/drive/route.ts) (channel id + token match `Source.syncCursor.driveChannel`), [`notion`](../app/api/webhooks/notion/route.ts) (HMAC `X-Notion-Signature`). Both queue a deduped `source.sync` (trigger `webhook`) 30 s later so bursts collapse.
- **Deploy**: [`vercel.json`](../vercel.json) cron, [`prisma/sql/011_pg_cron.sql`](../prisma/sql/011_pg_cron.sql), multi-stage non-root [`Dockerfile`](../Dockerfile), `worker` service in [`docker-compose.yml`](../docker-compose.yml), Redis and BullMQ removed (`lib/redis.ts` deleted).

## Decisions

- **Postgres, not Redis/BullMQ.** The data is already in Postgres, Vercel has no long-lived processes, and one less service to secure (ENT-25 flagged unauthenticated Redis). `SKIP LOCKED` gives safe concurrent claiming; at Noviant's volume (a few jobs per source per hour) the table is tiny.
- **dedupeKey is held only while a job is active**, then cleared. That makes "one sync per source at a time" a unique constraint, and the same key can be queued again later. Enqueueing an active key returns the existing job and pulls it forward if the new request is sooner (manual sync beats a later scheduled one).
- **The handler owns the SyncRun**, not the connector. That is what closes CON-12: whatever the connector throws (missing token, revoked grant, before its own try), the run is finished as failed and the source shows `error` + message. Transient errors (429/5xx/network) are rethrown for a queue retry; everything else fails the job at once (no point retrying a revoked token 5 times).
- **Three ways jobs run.** Manual syncs start immediately via `after()` (inline kick); the cron/worker picks up everything else. If the inline run dies, the lock expires and the cron recovers it.
- **itemsIndexed is counted** from documents (`indexStatus != failed`) at the end of each run instead of incremented, so it can never drift.
- **Failed embedding keeps the old chunks and hash.** The document stays searchable (stale) and is marked `failed`; the "unchanged" check also requires `indexStatus = indexed`, so the next run re-embeds it.
- **No embedding fallback.** ada-002 vectors live in a different space; mixing them silently breaks search. A 403/404 on the model is a configuration error with a clear message.
- **Vercel cron is daily** (`17 4 * * *`): Hobby only allows daily crons and rejects deploys with more. Real cadence comes from Supabase pg_cron every 5 min (011_pg_cron.sql) or, on Pro, changing the schedule to `*/5 * * * *`.
- **Notion verification token**: Notion sends it once to the endpoint. It is printed only when `NOTION_WEBHOOK_LOG_VERIFICATION=1` is set for the setup moment; otherwise we never log it.

## Gotchas

- **The btree vector index.** `prisma db push` turns `@@index([embedding], map: "idx_chunks_embedding")` into a BTREE. A btree row is max 2704 bytes; a 1536-dim vector is ~6 KB, so every real embedding insert fails ("index row size 6160 exceeds btree version 4 maximum 2704"). Nobody noticed because local DBs had 0 embeddings. `prisma/sql/010_jobs.sql` and `scripts/init-pgvector.ts` drop it, pin the column to `vector(1536)` and create HNSW. The schema still declares the btree, so a later `db push` would bring it back: the `@@index` must go and the column should become `Unsupported("vector(1536)")` (coordinator).
- `timestamp without time zone` columns hold UTC. Raw SQL compares against `timezone('utc', now())` and casts ISO strings (`'…Z'::timestamp(3)`), never `now()` or node-pg Date params, so a non-UTC session time zone cannot shift times.
- `jobs.updated_at` has no DB default (Prisma `@updatedAt`), so raw UPDATEs set it explicitly and inserts go through Prisma (`createManyAndReturn` + `skipDuplicates` = `ON CONFLICT DO NOTHING RETURNING`).
- The OpenAI SDK retries by itself (2×); we set `maxRetries: 0` so `lib/retry.ts` is the only policy.
- `after()` throws outside a request scope; tests set `JOBS_RUN_INLINE=false`.
- Docker: `@prisma/adapter-pg`, `pg` and `tsx` are runtime deps listed under devDependencies. The prod-deps stage moves them into dependencies inside the image before `npm install --omit=dev` (tested locally: 1.8 GB vs 2.0 GB node_modules, no eslint/vitest). The real size win needs `output: "standalone"` in next.config.ts.

## Migrations plan (ENT-25)

1. Coordinator generates a baseline: `prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script > prisma/migrations/0000_baseline/migration.sql`, then appends the `prisma/sql/*.sql` files as later migrations (they are idempotent), and marks the baseline applied on existing DBs with `prisma migrate resolve --applied 0000_baseline`.
2. Deploys run `prisma migrate deploy` (Vercel build step or a one-off `docker compose run --rm app npx prisma migrate deploy`), never `db push`.
3. Fix the schema first (vector `@@index`, see Gotchas) so the baseline does not recreate the btree.

## How to test it

```bash
DB=postgresql://postgres@localhost:5433/corely_test
TEST_DATABASE_URL=$DB DATABASE_URL=$DB npx vitest run lib/retry.test.ts lib/embeddings.test.ts lib/jobs \
  modules/sources/pipeline.test.ts app/api/cron app/api/webhooks "app/api/sources/[sourceId]/sync"
```

By hand: set `CRON_SECRET`, then `curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3200/api/cron/run`. Click "Sync now" on a source and watch `select type,status,attempts,last_error from jobs order by created_at desc` and the sync history dialog. Worker: `npm run worker`. Re-embed everything after a model change: `npx tsx scripts/reindex.ts --force --run`.

## Still open

- **Owner**: set `CRON_SECRET` (≥16 chars) on Vercel; run `011_pg_cron.sql` in Supabase with the Vault secrets (or move to Vercel Pro and a 5-minute schedule); `OPENAI_API_KEY` must be set for indexing/search; for Notion webhooks create the subscription in the Notion integration, capture the token once (`NOTION_WEBHOOK_LOG_VERIFICATION=1`) and set `NOTION_WEBHOOK_VERIFICATION_TOKEN`.
- **Wave 2**: move connectors onto the pipeline (accept `(sourceId, { runId, trigger, hint })`, call `upsertDocument`/`purgeUnseen` with `runId`, don't call `startSyncRun`/`finishSyncRun`, don't set Source.status), use `withRetry`/`fetchWithRetry`, register Drive `changes.watch` channels into `Source.syncCursor.driveChannel = { id, token, resourceId, expiration }` and renew them, and implement the change feeds.
- OAuth callbacks (Notion, Gmail) still sync inline; they should call `enqueueSourceSync(source, "connect")`. The scheduler marks a source stuck in `syncing` as `error` after 30 min anyway.
- Retrieval should filter `embedding_model = EMBEDDING_MODEL` (or NULL for legacy rows).
- Schedule settings are in the source settings dialog (Sync schedule picker, [67](67-roadmap-quick-wins.md)); the defaults (on, 60 min) apply until someone changes them.
