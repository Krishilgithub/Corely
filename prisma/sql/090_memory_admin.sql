-- 090_memory_admin.sql: admin memory governance (memory:manage). Idempotent.
-- lib/rbac.ts adds memory:manage (FeaturePermissions). New workspaces get it from the Admin default
-- role; stored workspace-admin roles (holding teams:manage or settings:manage) get it here.
UPDATE workspace_roles
SET permissions = (
  SELECT jsonb_agg(DISTINCT p ORDER BY p)
  FROM jsonb_array_elements_text(permissions::jsonb || '["memory:manage"]'::jsonb) AS p
)
WHERE jsonb_typeof(permissions::jsonb) = 'array'
  AND (permissions::jsonb @> '["teams:manage"]'::jsonb OR permissions::jsonb @> '["settings:manage"]'::jsonb)
  AND NOT permissions::jsonb @> '["memory:manage"]'::jsonb;

-- "Manage memory" filters: by author and by corrected (edited) rows.
CREATE INDEX IF NOT EXISTS idx_org_memories_author
  ON org_memories (workspace_id, author_id) WHERE author_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_org_memories_edited
  ON org_memories (workspace_id, edited_at) WHERE edited_at IS NOT NULL;
