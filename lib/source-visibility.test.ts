import { describe, expect, it } from "vitest";
import {
  canChangeSourceVisibility,
  canManageSource,
  canReadSource,
  resolveSourceVisibility,
} from "./source-visibility";
import { DefaultRoles, OptInPermissions, Permissions } from "./rbac";

const owner = { id: "owner", roleId: "role-dev", permissions: DefaultRoles.DEVELOPER.permissions };
const colleague = { id: "colleague", roleId: "role-viewer", permissions: DefaultRoles.VIEWER.permissions };
const admin = { id: "admin", roleId: "role-admin", permissions: DefaultRoles.ADMIN.permissions };
const auditor = { id: "auditor", roleId: "role-audit", permissions: [Permissions.SOURCES_READ, OptInPermissions.SOURCES_READ_ALL] };

describe("resolveSourceVisibility", () => {
  it("keeps explicit values and maps the legacy 'admins' value to private", () => {
    expect(resolveSourceVisibility({ type: "slack", config: { permissions: "everyone" } })).toBe("everyone");
    expect(resolveSourceVisibility({ type: "slack", config: { permissions: "roles" } })).toBe("roles");
    expect(resolveSourceVisibility({ type: "slack", config: { permissions: "private" } })).toBe("private");
    expect(resolveSourceVisibility({ type: "slack", config: { permissions: "admins" } })).toBe("private");
  });
  it("defaults personal sources to private and workspace tools to everyone", () => {
    expect(resolveSourceVisibility({ type: "gmail", config: {} })).toBe("private");
    expect(resolveSourceVisibility({ type: "gmail", config: null })).toBe("private");
    expect(resolveSourceVisibility({ type: "notion", config: {} })).toBe("everyone");
    expect(resolveSourceVisibility({ type: "manual_upload", config: { permissions: "nonsense" } })).toBe("everyone");
  });
  it("treats Outlook, Outlook Calendar and WhatsApp like Gmail: private until the owner shares them", () => {
    for (const type of ["microsoft_outlook", "microsoft_calendar", "whatsapp", "google_calendar"]) {
      expect(resolveSourceVisibility({ type, config: {} })).toBe("private");
      expect(canReadSource(colleague, { userId: "owner", type, config: {} })).toBe(false);
      expect(canReadSource(admin, { userId: "owner", type, config: {} })).toBe(false);
      expect(canChangeSourceVisibility(admin, { userId: "owner", type, config: {} })).toBe(false);
      expect(canChangeSourceVisibility(owner, { userId: "owner", type, config: {} })).toBe(true);
      // Shared on purpose by its owner: then everyone reads it.
      expect(canReadSource(colleague, { userId: "owner", type, config: { permissions: "everyone" } })).toBe(true);
    }
    // Workspace tools from Microsoft 365 stay shared by default.
    expect(resolveSourceVisibility({ type: "microsoft_teams", config: {} })).toBe("everyone");
    expect(resolveSourceVisibility({ type: "microsoft_onedrive", config: {} })).toBe("everyone");
  });
});

describe("canReadSource", () => {
  const gmail = { userId: "owner", type: "gmail", config: {} };
  it("lets only the owner read a private mailbox, even workspace admins (CON-01)", () => {
    expect(canReadSource(owner, gmail)).toBe(true);
    expect(canReadSource(colleague, gmail)).toBe(false);
    expect(canReadSource(admin, gmail)).toBe(false);
  });
  it("lets a role holding the opt-in sources:read_all read everything", () => {
    expect(canReadSource(auditor, gmail)).toBe(true);
  });
  it("no default role holds sources:read_all", () => {
    for (const role of Object.values(DefaultRoles)) {
      expect(role.permissions as string[]).not.toContain(OptInPermissions.SOURCES_READ_ALL);
    }
  });
  it("shares with listed roles only", () => {
    const drive = { userId: "owner", type: "google_drive", config: { permissions: "roles", sharedRoleIds: ["role-viewer"] } };
    expect(canReadSource(colleague, drive)).toBe(true);
    expect(canReadSource(admin, drive)).toBe(false);
    expect(canReadSource({ ...colleague, roleId: null }, drive)).toBe(false);
  });
  it("sources:read alone no longer means 'read every source'", () => {
    const privateNotion = { userId: "owner", type: "notion", config: { permissions: "private" } };
    expect(canReadSource({ id: "x", roleId: "r", permissions: [Permissions.SOURCES_READ] }, privateNotion)).toBe(false);
  });
});

describe("canManageSource / canChangeSourceVisibility", () => {
  const ownSlack = { userId: "owner", type: "slack", config: {} };
  it("owners with sources:write manage their source; others need sources:manage", () => {
    expect(canManageSource(owner, ownSlack)).toBe(true);
    expect(canManageSource(colleague, ownSlack)).toBe(false);
    expect(canManageSource({ ...owner, id: "dev2" }, ownSlack)).toBe(false);
    expect(canManageSource(admin, ownSlack)).toBe(true);
  });
  it("viewers can't manage even their own source", () => {
    expect(canManageSource(colleague, { userId: "colleague", type: "slack", config: {} })).toBe(false);
  });
  it("the shared upload bucket belongs to every writer", () => {
    expect(canManageSource({ ...owner, id: "dev2" }, { userId: "owner", type: "manual_upload", config: {} })).toBe(true);
  });
  it("only the owner can re-share a personal mailbox", () => {
    const gmail = { userId: "owner", type: "gmail", config: {} };
    expect(canChangeSourceVisibility(owner, gmail)).toBe(true);
    expect(canChangeSourceVisibility(admin, gmail)).toBe(false);
    expect(canChangeSourceVisibility(admin, ownSlack)).toBe(true);
    expect(canChangeSourceVisibility(colleague, ownSlack)).toBe(false);
  });
});
