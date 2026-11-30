-- 010_jobs.sql — job queue, scheduled sync and ingestion pipeline support (Wave 1, A3).
-- Idempotent: safe to run more than once. Apply with:
--   psql "$DATABASE_URL" -f prisma/sql/010_jobs.sql

-- ── Job queue ───────────────────────────────────────────────────────────────
-- Claim scans only queued jobs that are due (lib/jobs/queue.ts claimJobs).
CREATE INDEX IF NOT EXISTS jobs_queued_run_at_idx ON jobs (run_at) WHERE status = 'queued';
-- Stuck-lock recovery scans running jobs by lock age.
CREATE INDEX IF NOT EXISTS jobs_running_locked_at_idx ON jobs (locked_at) WHERE status = 'running';
-- Finished-job cleanup.
CREATE INDEX IF NOT EXISTS jobs_finished_at_idx ON jobs (finished_at) WHERE finished_at IS NOT NULL;
-- "Is a sync of this source running?" (source.sync handler and scheduler).
CREATE INDEX IF NOT EXISTS jobs_source_sync_source_idx ON jobs ((payload->>'sourceId')) WHERE type = 'source.sync';

-- ── Scheduler ───────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS sources_next_sync_at_idx ON sources (next_sync_at) WHERE schedule_enabled;
CREATE INDEX IF NOT EXISTS sync_runs_running_idx ON sync_runs (started_at) WHERE status = 'running';

-- ── Pipeline ────────────────────────────────────────────────────────────────
-- purgeUnseen deletes a source's documents by last_seen_at.
CREATE INDEX IF NOT EXISTS documents_source_last_seen_idx ON documents (source_id, last_seen_at);
-- Replacing a document's chunks deletes by document_id.
CREATE INDEX IF NOT EXISTS document_chunks_document_id_idx ON document_chunks (document_id);

-- Documents indexed by the pre-pipeline connectors have chunks but the default status 'pending'.
UPDATE documents d SET index_status = 'indexed'
 WHERE d.index_status = 'pending'
   AND EXISTS (SELECT 1 FROM document_chunks c WHERE c.document_id = d.id);

-- ── Vector index ────────────────────────────────────────────────────────────
-- `prisma db push` creates idx_chunks_embedding as a BTREE (schema.prisma has
-- @@index([embedding], map: "idx_chunks_embedding")). A btree row holds at most 2704 bytes and a
-- 1536-dim vector is ~6 KB, so EVERY insert of a real embedding fails with "index row size exceeds
-- btree maximum". Replace it with an HNSW cosine index. HNSW needs a fixed dimension, so pin the
-- column to vector(1536) (text-embedding-3-small, lib/embeddings.ts EMBEDDING_DIMENSIONS).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_class i JOIN pg_am am ON am.oid = i.relam
     WHERE i.relname = 'idx_chunks_embedding' AND i.relkind = 'i' AND am.amname <> 'hnsw'
  ) THEN
    EXECUTE 'DROP INDEX idx_chunks_embedding';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_attribute a
     WHERE a.attrelid = 'document_chunks'::regclass AND a.attname = 'embedding' AND a.atttypmod = -1
  ) THEN
    -- Fails loudly if any stored vector is not 1536-dim (e.g. from another model): fix those first.
    EXECUTE 'ALTER TABLE document_chunks ALTER COLUMN embedding TYPE vector(1536) USING embedding::vector(1536)';
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_chunks_embedding ON document_chunks
  USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
