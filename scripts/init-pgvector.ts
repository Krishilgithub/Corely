/**
 * One-time (idempotent) pgvector setup: `npx tsx scripts/init-pgvector.ts`
 *
 * `prisma db push` cannot create a usable vector index (schema.prisma marks the column
 * Unsupported("vector") and its @@index becomes a btree, which rejects 1536-dim rows). This script:
 *  1. enables the vector extension,
 *  2. makes document_chunks.embedding a vector(EMBEDDING_DIMENSIONS),
 *  3. replaces a non-HNSW idx_chunks_embedding with an HNSW cosine index,
 *  4. (re)creates match_chunks(), filtered to the current embedding model.
 * Same SQL as prisma/sql/010_jobs.sql (vector part). Fails with a non-zero exit code on any error.
 */
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

async function main() {
  const { prisma } = await import("../lib/db");
  const { EMBEDDING_MODEL, EMBEDDING_DIMENSIONS } = await import("../lib/embeddings");
  const dims = Number(EMBEDDING_DIMENSIONS);

  await prisma.$executeRawUnsafe(`CREATE EXTENSION IF NOT EXISTS vector;`);
  console.log("[pgvector] extension ready");

  const column = await prisma.$queryRawUnsafe<{ typmod: number }[]>(
    `SELECT a.atttypmod AS typmod FROM pg_attribute a
      WHERE a.attrelid = 'document_chunks'::regclass AND a.attname = 'embedding' AND NOT a.attisdropped`
  );
  if (column.length === 0) {
    await prisma.$executeRawUnsafe(`ALTER TABLE document_chunks ADD COLUMN embedding vector(${dims});`);
    console.log(`[pgvector] added document_chunks.embedding vector(${dims})`);
  } else if (Number(column[0].typmod) === -1) {
    // Throws if a stored vector has another dimension (a different model): re-embed those first.
    await prisma.$executeRawUnsafe(
      `ALTER TABLE document_chunks ALTER COLUMN embedding TYPE vector(${dims}) USING embedding::vector(${dims});`
    );
    console.log(`[pgvector] pinned document_chunks.embedding to vector(${dims})`);
  }

  const index = await prisma.$queryRawUnsafe<{ method: string }[]>(
    `SELECT am.amname AS method FROM pg_class i JOIN pg_am am ON am.oid = i.relam
      WHERE i.relname = 'idx_chunks_embedding' AND i.relkind = 'i'`
  );
  if (index.length > 0 && index[0].method !== "hnsw") {
    await prisma.$executeRawUnsafe(`DROP INDEX idx_chunks_embedding;`);
    console.log(`[pgvector] dropped ${index[0].method} idx_chunks_embedding (cannot hold ${dims}-dim vectors)`);
  }
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS idx_chunks_embedding ON document_chunks
    USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);`);
  console.log("[pgvector] HNSW index ready");

  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION match_chunks(
      query_embedding   vector(${dims}),
      workspace_filter  UUID,
      match_threshold   FLOAT DEFAULT 0.6,
      match_count       INT DEFAULT 5
    )
    RETURNS TABLE (id UUID, content TEXT, document_id UUID, source_id UUID, metadata JSONB, similarity FLOAT)
    LANGUAGE sql STABLE
    -- Pinned search_path (Supabase lint 0011); prisma/sql/001_hardening.sql does the same.
    SET search_path = public, extensions, pg_temp
    AS $$
      SELECT dc.id, dc.content, dc.document_id, dc.source_id, dc.metadata,
             1 - (dc.embedding <=> query_embedding) AS similarity
        FROM document_chunks dc
       WHERE dc.workspace_id = workspace_filter
         AND (dc.embedding_model IS NULL OR dc.embedding_model = '${EMBEDDING_MODEL}')
         AND 1 - (dc.embedding <=> query_embedding) > match_threshold
       ORDER BY dc.embedding <=> query_embedding
       LIMIT match_count;
    $$;`);
  // Only the server (service role / Prisma) may call it, never the public API roles.
  await prisma.$executeRawUnsafe(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE 'REVOKE ALL ON FUNCTION match_chunks(vector, uuid, double precision, integer) FROM anon, authenticated, public';
      END IF;
    END $$;`);
  console.log("[pgvector] match_chunks() ready");

  await prisma.$disconnect();
}

main().catch(err => {
  console.error("[pgvector] Setup failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
