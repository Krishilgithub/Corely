-- 030_document_access.sql: indexes for document-level ACLs (CON-02). Idempotent.
-- Used by lib/document-access.ts (documentAclSql / documentAclWhere) in retrieval, search and document lists.
-- document_access already has its primary key (document_id, principal_type, principal_id) and a
-- (principal_type, principal_id) index from the Prisma schema; external_identities has (user_id).
--
-- Most documents are not restricted. The ACL check probes this small partial index, so
-- unrestricted documents cost almost nothing; restricted ones then probe document_access by
-- its primary key.
CREATE INDEX IF NOT EXISTS idx_documents_restricted
  ON documents (id) WHERE acl_mode = 'restricted';

-- Owners see every document in their sources: getDocumentAccessContext lists a reader's own
-- sources by (workspace_id, user_id).
CREATE INDEX IF NOT EXISTS idx_sources_workspace_user
  ON sources (workspace_id, user_id);
