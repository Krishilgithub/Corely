-- Wave 3 / C6 (workflows, AI-03 + AI-18): workflow permissions on roles that already exist.
-- lib/rbac.ts adds workflows:manage, workflows:run and workflows:approve. New workspaces get them
-- from DefaultRoles; stored roles get them here:
--   * roles holding projects:manage (who could edit workflows before) get workflows:manage + workflows:run;
--   * workspace-admin roles (teams:manage or settings:manage) also get workflows:approve.
-- Idempotent: re-running changes nothing.
UPDATE workspace_roles
SET permissions = (
  SELECT jsonb_agg(DISTINCT p ORDER BY p)
  FROM jsonb_array_elements_text(permissions::jsonb || '["workflows:manage","workflows:run"]'::jsonb) AS p
)
WHERE jsonb_typeof(permissions::jsonb) = 'array'
  AND permissions::jsonb @> '["projects:manage"]'::jsonb
  AND NOT permissions::jsonb @> '["workflows:manage","workflows:run"]'::jsonb;

UPDATE workspace_roles
SET permissions = (
  SELECT jsonb_agg(DISTINCT p ORDER BY p)
  FROM jsonb_array_elements_text(permissions::jsonb || '["workflows:manage","workflows:run","workflows:approve"]'::jsonb) AS p
)
WHERE jsonb_typeof(permissions::jsonb) = 'array'
  AND (permissions::jsonb @> '["teams:manage"]'::jsonb OR permissions::jsonb @> '["settings:manage"]'::jsonb)
  AND NOT permissions::jsonb @> '["workflows:manage","workflows:run","workflows:approve"]'::jsonb;

-- Workflow runs/approvals are listed per workspace and status; the scheduler looks for due workflows.
CREATE INDEX IF NOT EXISTS workflows_due_idx ON workflows (next_run_at) WHERE enabled = true AND next_run_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS approvals_run_idx ON approvals (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS approvals_expiry_idx ON approvals (expires_at) WHERE status = 'pending';
