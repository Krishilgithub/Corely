-- 100_group_members.sql: indexes for group-shared documents (external_group principals). Idempotent.
-- Used by lib/document-access.ts:
--   documentAclSql  probes external_group_members by its primary key (workspace_id, provider, group_id,
--                   member_id) from each external_group row of document_access.
--   getUserGroups   lists a reader's groups: provider accounts use the Prisma index
--                   (workspace_id, provider, member_id); emails are matched across providers, so they
--                   need this partial index without the provider column.
CREATE INDEX IF NOT EXISTS idx_external_group_members_email
  ON external_group_members (workspace_id, member_id) WHERE member_type = 'email';

-- document_access rows for groups are looked up per document (primary key); this partial index makes
-- "which documents is group X on" (group removal, diagnostics) cheap without widening the main index.
CREATE INDEX IF NOT EXISTS idx_document_access_groups
  ON document_access (provider, principal_id) WHERE principal_type = 'external_group';
