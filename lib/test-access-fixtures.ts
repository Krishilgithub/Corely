/**
 * Test fixtures for the data-access rules (DB tests only). Builds one throw-away workspace
 * with the default roles, a custom role, four people and sources with every visibility, and
 * a way to make `auth()` / `requirePermission()` act as any of those people.
 *
 *   const fx = await createAccessFixture();
 *   actAs(fx.users.dev);            // with vi.mock("@/lib/auth-server", () => authMock)
 *   ...
 *   await fx.cleanup();
 */
import crypto from "crypto";
import { vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { DefaultRoles, hasPermission, Permissions, type Permission } from "./rbac";

let currentUserId: string | null = null;

/** Who the mocked auth() returns. null = signed out. */
export function actAs(user: { id: string } | null) {
  currentUserId = user?.id ?? null;
}

async function loadCurrentUser() {
  if (!currentUserId) throw new Error("Unauthorized");
  const user = await prisma.user.findUnique({
    where: { id: currentUserId },
    include: { workspace: true, workspaceRole: true },
  });
  if (!user) throw new Error("User not found");
  return user;
}

/** Drop-in replacement for lib/auth-server in route tests: vi.mock("@/lib/auth-server", () => authMock). */
export const authMock = {
  auth: vi.fn(async () => {
    const user = await loadCurrentUser();
    return { user, workspace: user.workspace };
  }),
  requirePermission: vi.fn(async (permission: Permission) => {
    const user = await loadCurrentUser();
    if (!user.workspaceRole || !hasPermission(user.workspaceRole.permissions, permission)) {
      throw new Error("Forbidden: Insufficient permissions");
    }
    return user;
  }),
};

export async function createAccessFixture() {
  const tag = crypto.randomBytes(5).toString("hex");
  const workspace = await prisma.workspace.create({ data: { name: `A2 test ${tag}`, slug: `a2-test-${tag}` } });

  const role = (name: string, permissions: string[]) =>
    prisma.workspaceRole.create({ data: { workspaceId: workspace.id, name, permissions } });
  const [adminRole, devRole, viewerRole, financeRole] = await Promise.all([
    role("Admin", DefaultRoles.ADMIN.permissions),
    role("Developer", DefaultRoles.DEVELOPER.permissions),
    role("Viewer", DefaultRoles.VIEWER.permissions),
    role("Finance", [Permissions.SOURCES_READ, Permissions.MEMORY_READ, Permissions.PROJECTS_READ]),
  ]);

  const person = (key: string, roleId: string, legacyRole = "member") =>
    prisma.user.create({
      data: { workspaceId: workspace.id, email: `a2-${key}-${tag}@example.test`, name: `${key} ${tag}`, role: legacyRole, roleId },
    });
  const admin = await person("admin", adminRole.id, "admin");
  const dev = await person("dev", devRole.id);
  // Legacy role string "admin" must grant nothing on its own (ENT-27).
  const viewer = await person("viewer", viewerRole.id, "admin");
  const finance = await person("finance", financeRole.id);

  const source = (userId: string, type: string, name: string, config: Prisma.InputJsonObject = {}) =>
    prisma.source.create({ data: { workspaceId: workspace.id, userId, type, name, config, status: "synced" } });
  const sources = {
    devGmail: await source(dev.id, "gmail", "Dev mailbox"), // personal, unset → private
    adminSlack: await source(admin.id, "slack", "Company Slack"), // workspace tool, unset → everyone
    devNotionPrivate: await source(dev.id, "notion", "Dev private Notion", { permissions: "private" }),
    adminDriveFinance: await source(admin.id, "google_drive", "Finance Drive", { permissions: "roles", sharedRoleIds: [financeRole.id] }),
    adminLegacyRestricted: await source(admin.id, "github", "Legacy restricted", { permissions: "admins" }),
    adminGmailShared: await source(admin.id, "gmail", "Admin shared mailbox", { permissions: "everyone" }),
  };

  const docs: Record<keyof typeof sources, string> = {} as Record<keyof typeof sources, string>;
  for (const [key, s] of Object.entries(sources) as Array<[keyof typeof sources, { id: string; name: string }]>) {
    const d = await prisma.document.create({
      data: {
        workspaceId: workspace.id,
        sourceId: s.id,
        externalId: `ext-${key}`,
        title: `Doc in ${s.name}`,
        rawContent: `SECRET CONTENT of ${s.name}`,
      },
    });
    docs[key] = d.id;
  }

  return {
    workspace,
    roles: { adminRole, devRole, viewerRole, financeRole },
    users: { admin, dev, viewer, finance },
    sources,
    docs,
    async cleanup() {
      await prisma.source.deleteMany({ where: { workspaceId: workspace.id } });
      await prisma.workspace.delete({ where: { id: workspace.id } });
    },
  };
}

export type AccessFixture = Awaited<ReturnType<typeof createAccessFixture>>;
