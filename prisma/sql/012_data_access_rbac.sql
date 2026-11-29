-- Wave 1 / A2 (data access): new permissions on roles that already exist.
-- lib/rbac.ts adds sources:manage and explicit workspace-admin permissions (ENT-27). New
-- workspaces get them from DefaultRoles; stored roles get them here. Every role that holds
-- teams:manage (the old de facto "workspace admin") receives them, so no admin loses access.
-- sources:read_all is opt-in and is deliberately NOT granted to anyone (CON-01).
-- Idempotent: re-running changes nothing.
UPDATE workspace_roles
SET permissions = (
  SELECT jsonb_agg(DISTINCT p ORDER BY p)
  FROM jsonb_array_elements_text(
    permissions::jsonb
      || '["sources:manage","settings:manage","members:manage","audit:read","apikeys:manage","billing:manage"]'::jsonb
  ) AS p
)
WHERE jsonb_typeof(permissions::jsonb) = 'array'
  AND permissions::jsonb @> '["teams:manage"]'::jsonb
  AND NOT permissions::jsonb @> '["sources:manage","settings:manage","members:manage","audit:read","apikeys:manage","billing:manage"]'::jsonb;
