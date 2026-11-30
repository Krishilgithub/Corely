-- 020_search.sql: indexes for hybrid retrieval (AI-06) and usage analytics (AI-16).
-- Idempotent: safe to run more than once. Used by the queries in lib/retrieval/hybrid.ts.
--
-- The full-text index is an EXPRESSION index: queries must use exactly
-- to_tsvector('english', content) for Postgres to use it (lib/retrieval/hybrid.ts does).

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Full-text search over chunk text (websearch_to_tsquery / plainto_tsquery, ts_rank_cd).
CREATE INDEX IF NOT EXISTS idx_chunks_content_fts
  ON document_chunks USING gin (to_tsvector('english', content));

-- Exact identifiers (PLAT-412, ERR_CONN_RESET, config.prod.ts): ILIKE '%…%' uses trigrams.
CREATE INDEX IF NOT EXISTS idx_chunks_content_trgm
  ON document_chunks USING gin (content gin_trgm_ops);

-- Every retrieval filters by workspace and the caller's visible sources.
CREATE INDEX IF NOT EXISTS idx_chunks_workspace_source
  ON document_chunks (workspace_id, source_id);

-- Analytics: questions per period (chat_messages by session and time) and spend per month.
CREATE INDEX IF NOT EXISTS idx_chat_messages_session_created
  ON chat_messages (session_id, created_at);

CREATE INDEX IF NOT EXISTS idx_chat_sessions_workspace_updated
  ON chat_sessions (workspace_id, updated_at);
