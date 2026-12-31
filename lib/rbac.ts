import { prisma } from "./db";

// Define all valid system permissions.
// sources:read  = open the Sources pages and read the content of sources VISIBLE to you
//                 (your own, ones shared with everyone, ones shared with your role).
//                 It never means "read every source" (CON-01).
// sources:write = connect, upload and change your own sources (and the shared upload bucket).
// sources:manage = administer any source in the workspace (delete, change scope, sync) without
//                 gaining access to its content.
export const Permissions = {
  MEMORY_READ: "memory:read",
  MEMORY_WRITE: "memory:write",
  INSIGHTS_READ: "insights:read",
  INSIGHTS_WRITE: "insights:write",
  TEAMS_READ: "teams:read",
  TEAMS_MANAGE: "teams:manage",
  SOURCES_READ: "sources:read",
  SOURCES_WRITE: "sources:write",
  SOURCES_MANAGE: "sources:manage",
  PROJECTS_READ: "projects:read",
  PROJECTS_MANAGE: "projects:manage",
  // Explicit workspace-admin permissions (ENT-27), so "teams:manage" no longer doubles as
  // "workspace admin". prisma/sql/010_rbac_permissions.sql adds them to stored roles that
  // already hold teams:manage.
  SETTINGS_MANAGE: "settings:manage",
  MEMBERS_MANAGE: "members:manage",
  AUDIT_READ: "audit:read",
  APIKEYS_MANAGE: "apikeys:manage",
  BILLING_MANAGE: "billing:manage",
} as const;

// Workflows and actions (AI-03, AI-18), and memory governance (memory:manage). Default roles hold them (Admin all three), and
// prisma/sql/070_workflow_permissions.sql adds them to stored roles: workflows:manage +
// workflows:run to roles holding projects:manage, all three to workspace-admin roles
// (teams:manage / settings:manage). They are kept out of `Permissions` on purpose: the legacy
// "holds every permission = admin" check (lib/memberships.ts legacyRoleFor, used by the SSO
// break-glass login) must not start failing for admin roles saved before these existed.
export const FeaturePermissions = {
  WORKFLOWS_MANAGE: "workflows:manage",
  WORKFLOWS_RUN: "workflows:run",
  WORKFLOWS_APPROVE: "workflows:approve",
  // Memory governance: see and correct everything Noviant remembers in the workspace (every
  // manual and extracted memory except other people's private ones; content from documents the
  // admin can't open stays redacted). Admin default role; prisma/sql/090_memory_admin.sql adds it
  // to stored workspace-admin roles. See lib/memory/admin.ts.
  MEMORY_MANAGE: "memory:manage",
} as const;

// Permissions no default role holds. A workspace admin adds them to a role on purpose.
// They live outside `Permissions` so "has every permission" (the legacy admin check in
// app/api/workspace/members/helpers.ts) keeps meaning "has every default admin permission".
export const OptInPermissions = {
  // Read the content of EVERY source, including colleagues' private mailboxes (CON-01).
  SOURCES_READ_ALL: "sources:read_all",
} as const;

/** Every permission a role may hold: the defaults plus the opt-in ones. */
export const ALL_PERMISSIONS: readonly string[] = [
  ...Object.values(Permissions),
  ...Object.values(FeaturePermissions),
  ...Object.values(OptInPermissions),
];

export type Permission =
  | typeof Permissions[keyof typeof Permissions]
  | typeof FeaturePermissions[keyof typeof FeaturePermissions]
  | typeof OptInPermissions[keyof typeof OptInPermissions];

// Workflow permissions (AI-03).
// - READ: see the Automations page, definitions and run history (every default role).
// - MANAGE: create, edit, enable and delete workflows.
// - RUN: start a run by hand, test a workflow, and have Ask Noviant propose actions (AI-18).
// - APPROVE: approve or reject actions waiting in the Approvals inbox for any workflow.
//   The owner of a workflow may always decide on their own workflow's approvals.
// Marking an external step as auto-approved (no human approval) additionally needs settings:manage.
export const WorkflowPermissions = {
  READ: Permissions.PROJECTS_READ,
  MANAGE: FeaturePermissions.WORKFLOWS_MANAGE,
  RUN: FeaturePermissions.WORKFLOWS_RUN,
  APPROVE: FeaturePermissions.WORKFLOWS_APPROVE,
  AUTO_APPROVE: Permissions.SETTINGS_MANAGE,
} as const;

export const DefaultRoles = {
  ADMIN: {
    name: "Admin",
    description: "Full access to workspace settings and members. Reads the sources it owns or that are shared with it.",
    permissions: [...Object.values(Permissions), ...Object.values(FeaturePermissions)] as Permission[],
  },
  DEVELOPER: {
    name: "Developer",
    description: "Can read and write memory and sources, read insights.",
    permissions: [
      Permissions.MEMORY_READ,
      Permissions.MEMORY_WRITE,
      Permissions.SOURCES_READ,
      Permissions.SOURCES_WRITE,
      Permissions.INSIGHTS_READ,
      Permissions.TEAMS_READ,
      Permissions.PROJECTS_READ,
      Permissions.PROJECTS_MANAGE,
      FeaturePermissions.WORKFLOWS_MANAGE,
      FeaturePermissions.WORKFLOWS_RUN,
    ],
  },
  PRODUCT_MANAGER: {
    name: "Product Manager",
    description: "Can read and write insights, read memory and sources.",
    permissions: [
      Permissions.MEMORY_READ,
      Permissions.INSIGHTS_READ,
      Permissions.INSIGHTS_WRITE,
      Permissions.SOURCES_READ,
      Permissions.TEAMS_READ,
      Permissions.PROJECTS_READ,
      Permissions.PROJECTS_MANAGE,
      FeaturePermissions.WORKFLOWS_MANAGE,
      FeaturePermissions.WORKFLOWS_RUN,
    ],
  },
  VIEWER: {
    name: "Viewer",
    description: "Can only view memory, insights, and teams.",
    permissions: [
      Permissions.MEMORY_READ,
      Permissions.INSIGHTS_READ,
      Permissions.TEAMS_READ,
      Permissions.SOURCES_READ,
      Permissions.PROJECTS_READ,
    ],
  },
};

/**
 * Creates the default roles a workspace is missing (idempotent: roles that already exist by
 * name are kept as they are), then gives every legacy admin of the workspace (users.role
 * "admin" with no workspace role) the Admin role, so permissions come only from roles
 * (ENT-27; prisma/sql/015_backfill_admin_roles.sql does the same for existing data).
 * Registration creates roles inside its own transaction; call this for any other path that
 * creates a workspace or finds one without roles.
 * Returns the Admin role so it can be assigned to the creator.
 */
export async function createDefaultRolesForWorkspace(workspaceId: string) {
  const existing = await prisma.workspaceRole.findMany({ where: { workspaceId }, select: { name: true } });
  const have = new Set(existing.map((r) => r.name));
  const rolesData = Object.values(DefaultRoles)
    .filter((role) => !have.has(role.name))
    .map((role) => ({
      workspaceId,
      name: role.name,
      description: role.description,
      permissions: role.permissions,
    }));
  if (rolesData.length > 0) {
    await prisma.workspaceRole.createMany({ data: rolesData });
  }

  const adminRole = await prisma.workspaceRole.findFirst({
    where: { workspaceId, name: DefaultRoles.ADMIN.name },
    orderBy: { createdAt: "asc" },
  });
  if (adminRole) await assignAdminRoleToLegacyAdmins(workspaceId, adminRole.id);
  return adminRole;
}

/**
 * Gives users whose legacy `users.role` is "admin" and who have no workspace role the given
 * Admin role. Replaces the auto-heal auth() used to run on every request. Idempotent.
 */
export async function assignAdminRoleToLegacyAdmins(workspaceId: string, adminRoleId: string): Promise<number> {
  const { count } = await prisma.user.updateMany({
    where: { workspaceId, role: "admin", roleId: null },
    data: { roleId: adminRoleId },
  });
  return count;
}

/** True when `value` is a permission the app knows (default or opt-in). */
export function isKnownPermission(value: unknown): value is Permission {
  return typeof value === "string" && ALL_PERMISSIONS.includes(value);
}

/**
 * Validates if an array of permissions includes the required permission.
 */
export function hasPermission(userPermissions: unknown, requiredPermission: Permission): boolean {
  if (!Array.isArray(userPermissions)) return false;
  return userPermissions.includes(requiredPermission);
}

/**
 * Helper to ensure user has ALL required permissions
 */
export function hasAllPermissions(userPermissions: unknown, requiredPermissions: Permission[]): boolean {
  if (!Array.isArray(userPermissions)) return false;
  return requiredPermissions.every(p => userPermissions.includes(p));
}

/**
 * Helper to ensure user has ANY of the required permissions
 */
export function hasAnyPermission(userPermissions: unknown, requiredPermissions: Permission[]): boolean {
  if (!Array.isArray(userPermissions)) return false;
  return requiredPermissions.some(p => userPermissions.includes(p));
}
