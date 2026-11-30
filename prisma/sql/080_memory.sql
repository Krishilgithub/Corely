-- 080_memory.sql: org memory retrieval, insights, digests and the feedback learning loop (AI-09, AI-05, AI-15).
-- Idempotent: safe to run more than once. Used by lib/memory, lib/insights, lib/digest and lib/project-matching.ts.

-- ── Memory retrieval (lib/memory/search.ts) ──────────────────────────────────
-- Cosine HNSW over memory embeddings. Partial: hand-written memories saved before an embedding
-- key was configured have no vector. (A btree index cannot hold 1536-dim vectors; see 010_jobs.sql.)
CREATE INDEX IF NOT EXISTS idx_org_memories_embedding_hnsw
  ON org_memories USING hnsw (embedding vector_cosine_ops)
  WHERE embedding IS NOT NULL;

-- Listing / filtering on the Memory page and the Ask memory retriever.
CREATE INDEX IF NOT EXISTS idx_org_memories_workspace_status
  ON org_memories (workspace_id, status, category, created_at DESC);

-- Reconciling a document's extracted memories when it changes.
CREATE INDEX IF NOT EXISTS idx_org_memories_source_document
  ON org_memories (source_document_id) WHERE source_document_id IS NOT NULL;

-- Decision history: "what superseded this".
CREATE INDEX IF NOT EXISTS idx_org_memories_superseded_by
  ON org_memories (superseded_by) WHERE superseded_by IS NOT NULL;

-- Keyword fallback when no embedding is available.
CREATE INDEX IF NOT EXISTS idx_org_memories_text_trgm
  ON org_memories USING gin ((title || ' ' || content) gin_trgm_ops);

-- Extracted memories die with their document. The FK is ON DELETE SET NULL (so hand-written memories
-- that cite a document survive), which on its own would turn a memory extracted from a private document
-- into an unattributed one that everyone can see. Memories a person wrote (author_id set) are kept.
-- Decisions the deleted memories had superseded become active again.
CREATE OR REPLACE FUNCTION corely_delete_document_memories() RETURNS trigger
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE org_memories SET status = 'active', superseded_by = NULL
   WHERE superseded_by IN (
     SELECT id FROM org_memories WHERE source_document_id = OLD.id AND author_id IS NULL
   );
  DELETE FROM org_memories WHERE source_document_id = OLD.id AND author_id IS NULL;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
REVOKE EXECUTE ON FUNCTION corely_delete_document_memories() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_documents_delete_memories ON documents;
CREATE TRIGGER trg_documents_delete_memories
  BEFORE DELETE ON documents
  FOR EACH ROW EXECUTE FUNCTION corely_delete_document_memories();

-- ── Changed documents after a sync (source.synced handler) ──────────────────
CREATE INDEX IF NOT EXISTS idx_documents_source_indexed
  ON documents (source_id, indexed_at);

-- ── Learning loop (lib/memory/feedback.ts) ───────────────────────────────────
-- "Answers that cited document X and were rated": containment queries on chat_messages.sources.
CREATE INDEX IF NOT EXISTS idx_chat_messages_sources_gin
  ON chat_messages USING gin (sources jsonb_path_ops)
  WHERE sources IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_chat_messages_feedback
  ON chat_messages (created_at) WHERE feedback IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_documents_feedback_score
  ON documents (workspace_id) WHERE feedback_score <> 0;

-- ── Insights (lib/insights) ──────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_insights_workspace_kind
  ON insights (workspace_id, kind, status);
