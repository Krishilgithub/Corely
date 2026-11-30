import { afterAll, beforeAll, expect, it } from "vitest";
import { describeDb } from "./test-utils";
import { createAccessFixture, type AccessFixture } from "./test-access-fixtures";
import { getVisibleSourceIds } from "./source-access";
import { prisma } from "./db";
import { createDefaultRolesForWorkspace, OptInPermissions } from "./rbac";

describeDb("getVisibleSourceIds (DB)", () => {
  let fx: AccessFixture;
  beforeAll(async () => {
    fx = await createAccessFixture();
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  const visibleFor = async (u: { id: string }) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: u.id }, include: { workspaceRole: true } });
    return new Set(await getVisibleSourceIds(user));
  };

  it("owner sees their private sources; colleagues don't", async () => {
    const dev = await visibleFor(fx.users.dev);
    expect(dev.has(fx.sources.devGmail.id)).toBe(true);
    expect(dev.has(fx.sources.devNotionPrivate.id)).toBe(true);

    const admin = await visibleFor(fx.users.admin);
    expect(admin.has(fx.sources.devGmail.id)).toBe(false);
    expect(admin.has(fx.sources.devNotionPrivate.id)).toBe(false);
  });

  it("everyone sees workspace tools and explicitly shared sources", async () => {
    for (const u of Object.values(fx.users)) {
      const v = await visibleFor(u);
      expect(v.has(fx.sources.adminSlack.id)).toBe(true);
      expect(v.has(fx.sources.adminGmailShared.id)).toBe(true);
    }
  });

  it("role-shared sources reach only that role (and the owner)", async () => {
    expect((await visibleFor(fx.users.finance)).has(fx.sources.adminDriveFinance.id)).toBe(true);
    expect((await visibleFor(fx.users.dev)).has(fx.sources.adminDriveFinance.id)).toBe(false);
    expect((await visibleFor(fx.users.admin)).has(fx.sources.adminDriveFinance.id)).toBe(true);
  });

  it("legacy 'admins' (Restricted) is owner-only now, and the legacy role string grants nothing", async () => {
    // fx.users.viewer has users.role = "admin" but the Viewer workspace role.
    const viewer = await visibleFor(fx.users.viewer);
    expect(viewer.has(fx.sources.adminLegacyRestricted.id)).toBe(false);
    expect(viewer.has(fx.sources.devGmail.id)).toBe(false);
    expect((await visibleFor(fx.users.admin)).has(fx.sources.adminLegacyRestricted.id)).toBe(true);
  });

  it("the opt-in sources:read_all permission reads everything", async () => {
    const auditRole = await prisma.workspaceRole.create({
      data: { workspaceId: fx.workspace.id, name: "Auditor", permissions: ["sources:read", OptInPermissions.SOURCES_READ_ALL] },
    });
    const auditor = await prisma.user.create({
      data: { workspaceId: fx.workspace.id, email: `auditor-${fx.workspace.slug}@example.test`, roleId: auditRole.id },
    });
    const v = await visibleFor(auditor);
    for (const s of Object.values(fx.sources)) expect(v.has(s.id)).toBe(true);
  });

  it("never returns another workspace's sources", async () => {
    const other = await createAccessFixture();
    try {
      const v = await visibleFor(fx.users.admin);
      for (const s of Object.values(other.sources)) expect(v.has(s.id)).toBe(false);
    } finally {
      await other.cleanup();
    }
  });

  it("createDefaultRolesForWorkspace is idempotent and gives legacy admins the Admin role", async () => {
    const legacy = await prisma.user.create({
      data: { workspaceId: fx.workspace.id, email: `legacy-${fx.workspace.slug}@example.test`, role: "admin" },
    });
    const before = await prisma.workspaceRole.count({ where: { workspaceId: fx.workspace.id } });
    const adminRole = await createDefaultRolesForWorkspace(fx.workspace.id);
    expect(adminRole?.id).toBe(fx.roles.adminRole.id);
    // Admin, Developer, Viewer exist; only "Product Manager" was missing.
    expect(await prisma.workspaceRole.count({ where: { workspaceId: fx.workspace.id } })).toBe(before + 1);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: legacy.id } })).roleId).toBe(fx.roles.adminRole.id);
    // A legacy-string admin that already has a role keeps it.
    expect((await prisma.user.findUniqueOrThrow({ where: { id: fx.users.viewer.id } })).roleId).toBe(fx.roles.viewerRole.id);
    await createDefaultRolesForWorkspace(fx.workspace.id);
    expect(await prisma.workspaceRole.count({ where: { workspaceId: fx.workspace.id } })).toBe(before + 1);
  });
});
