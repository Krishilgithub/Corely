-- Wave 1 / A2: one-time backfill that replaces the auto-heal auth() used to do on every request.
-- Users whose legacy users.role is 'admin' but who have no workspace role get their workspace's
-- 'Admin' role, so permissions come only from the role (ENT-27). Idempotent: once every such user
-- has a role_id, re-running changes nothing. Workspaces without an 'Admin' role are left alone
-- (run createDefaultRolesForWorkspace for them first; lib/rbac.ts then assigns it).
UPDATE users u
SET role_id = r.id
FROM workspace_roles r
WHERE u.role = 'admin'
  AND u.role_id IS NULL
  AND r.workspace_id = u.workspace_id
  AND r.name = 'Admin'
  AND r.id = (
    SELECT r2.id FROM workspace_roles r2
    WHERE r2.workspace_id = u.workspace_id AND r2.name = 'Admin'
    ORDER BY r2.created_at ASC
    LIMIT 1
  );
