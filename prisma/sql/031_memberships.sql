-- Wave 2 / B5 (ENT-31): one Membership per existing user for their home workspace.
-- Before this, a user belonged to exactly one workspace (users.workspace_id + users.role_id).
-- The active workspace of a request is now sessions.workspace_id, and its role comes from the
-- membership. Idempotent: users who already have a membership for their home workspace are skipped.
INSERT INTO memberships (id, user_id, workspace_id, role_id, status, created_at, updated_at)
SELECT uuid_generate_v4(), u.id, u.workspace_id, u.role_id,
       CASE WHEN u.status = 'deactivated' THEN 'deactivated' ELSE 'active' END,
       u.created_at, now()
FROM users u
WHERE NOT EXISTS (
  SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.workspace_id = u.workspace_id
);

-- Members of a workspace by status (Members tab, seat counts).
CREATE INDEX IF NOT EXISTS memberships_workspace_status_idx ON memberships (workspace_id, status);

-- Case-insensitive email lookups (invites, SSO, SCIM userName filters).
CREATE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email));

-- SSO / SCIM lookups.
CREATE INDEX IF NOT EXISTS users_external_id_idx ON users (external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS teams_workspace_external_id_idx ON teams (workspace_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS verified_domains_workspace_idx ON verified_domains (workspace_id);
CREATE INDEX IF NOT EXISTS scim_tokens_workspace_idx ON scim_tokens (workspace_id);
