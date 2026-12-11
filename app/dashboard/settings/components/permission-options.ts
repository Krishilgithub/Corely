/**
 * Permission names and plain labels for the browser, grouped the way the roles editor shows them.
 * Keep in sync with ALL_PERMISSIONS in lib/rbac.ts (that file imports the database client, so it
 * cannot be imported here; permission-options.test.ts checks both lists match). The server checks
 * every value against the real list.
 */
export interface PermissionOption {
  value: string;
  label: string;
  /** Shown under the label in the roles editor. */
  hint?: string;
}

export const PERMISSION_GROUPS: { title: string; permissions: PermissionOption[] }[] = [
  {
    title: "Memory and insights",
    permissions: [
      { value: "memory:read", label: "View memory" },
      { value: "memory:write", label: "Add and edit memories" },
      { value: "memory:manage", label: "Manage everything Corely remembers", hint: "See, correct and delete every memory in the workspace, except other people's private ones." },
      { value: "insights:read", label: "View insights" },
      { value: "insights:write", label: "Edit insights" },
    ],
  },
  {
    title: "Sources",
    permissions: [
      { value: "sources:read", label: "View sources shared with them" },
      { value: "sources:write", label: "Connect and manage their own sources" },
      { value: "sources:manage", label: "Administer every source (without reading it)" },
      {
        value: "sources:read_all",
        label: "Read every source, including private mailboxes",
        hint: "Not part of any default role. Give it only to people who must see everyone's content.",
      },
    ],
  },
  {
    title: "Projects and workflows",
    permissions: [
      { value: "projects:read", label: "View projects, workflows and run history" },
      { value: "projects:manage", label: "Manage projects" },
      { value: "workflows:manage", label: "Create, edit and delete workflows" },
      { value: "workflows:run", label: "Run workflows and let Ask Corely propose actions" },
      { value: "workflows:approve", label: "Approve or reject actions for any workflow" },
    ],
  },
  {
    title: "People",
    permissions: [
      { value: "teams:read", label: "View teams" },
      { value: "teams:manage", label: "Manage teams, members and roles" },
      { value: "members:manage", label: "Invite, deactivate and remove members" },
    ],
  },
  {
    title: "Workspace administration",
    permissions: [
      { value: "settings:manage", label: "Manage workspace settings, SSO and security" },
      { value: "audit:read", label: "View the audit log" },
      { value: "apikeys:manage", label: "Manage API keys" },
      { value: "billing:manage", label: "Manage billing and plans" },
    ],
  },
];

export const PERMISSION_OPTIONS: PermissionOption[] = PERMISSION_GROUPS.flatMap((g) => g.permissions);

export function permissionLabel(value: string): string {
  return PERMISSION_OPTIONS.find((p) => p.value === value)?.label ?? value;
}

/** Permissions in the order the roles editor lists them; unknown values last. */
export function sortPermissions(values: string[]): string[] {
  const order = new Map(PERMISSION_OPTIONS.map((p, i) => [p.value, i]));
  return [...values].sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999));
}

/** Starting points in "Create role": a name and the permissions it usually needs. */
export interface RolePreset {
  name: string;
  description: string;
  permissions: string[];
}

export const ROLE_PRESETS: RolePreset[] = [
  {
    name: "Builder",
    description: "Builds automations and agents for their team, within the connector rules and budgets admins set.",
    permissions: ["memory:read", "insights:read", "sources:read", "sources:write", "projects:read", "workflows:manage", "workflows:run", "teams:read"],
  },
  {
    name: "Approver",
    description: "Reviews and approves actions that automations and agents want to take.",
    permissions: ["memory:read", "insights:read", "sources:read", "projects:read", "workflows:run", "workflows:approve", "teams:read"],
  },
  {
    name: "Viewer",
    description: "Reads answers, memory and insights. Changes nothing.",
    permissions: ["memory:read", "insights:read", "sources:read", "projects:read", "teams:read"],
  },
];
