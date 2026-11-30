/**
 * Member lists and counts come from memberships (ENT-31), not users.workspace_id: someone invited
 * from another workspace counts, someone deactivated here does not. Team member changes are audited
 * through logAudit (hash chain).
 */
import crypto from "crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { describeDb } from "@/lib/test-utils";
import { actAs, createAccessFixture, type AccessFixture } from "@/lib/test-access-fixtures";
import { prisma } from "@/lib/db";
import { verifyAuditChain } from "@/lib/audit";
import { activeMemberWhere } from "@/app/api/workspace/members/helpers";
import { getDashboardData } from "@/app/dashboard/dashboard-data";

vi.mock("@/lib/auth-server", async () => (await import("@/lib/test-access-fixtures")).authMock);

const { POST: addMembers } = await import("./route");
const { DELETE: removeMember } = await import("./[memberId]/route");
const { GET: contextStats } = await import("@/app/api/context-stats/route");
const { GET: analytics } = await import("@/app/api/analytics/route");

const post = (body: unknown) => new NextRequest("http://test/x", { method: "POST", body: JSON.stringify(body) });

describeDb("memberships decide who is in a workspace (DB)", () => {
  let fx: AccessFixture;
  let other: { id: string };
  let guest: { id: string };
  let leaver: { id: string };
  let outsider: { id: string };
  let team: { id: string };

  beforeAll(async () => {
    fx = await createAccessFixture();
    const tag = crypto.randomBytes(4).toString("hex");
    other = await prisma.workspace.create({ data: { name: `Other ${tag}`, slug: `w2f-other-${tag}` } });
    // Home elsewhere, invited here.
    guest = await prisma.user.create({ data: { workspaceId: other.id, email: `w2f-guest-${tag}@example.test`, name: "Guest" } });
    await prisma.membership.createMany({
      data: [
        { userId: guest.id, workspaceId: other.id, status: "active" },
        { userId: guest.id, workspaceId: fx.workspace.id, roleId: fx.roles.financeRole.id, status: "active" },
      ],
    });
    // Home here, but deactivated here.
    leaver = await prisma.user.create({ data: { workspaceId: fx.workspace.id, email: `w2f-leaver-${tag}@example.test`, name: "Leaver" } });
    await prisma.membership.create({ data: { userId: leaver.id, workspaceId: fx.workspace.id, status: "deactivated" } });
    // Only in the other workspace.
    outsider = await prisma.user.create({ data: { workspaceId: other.id, email: `w2f-out-${tag}@example.test`, name: "Outsider" } });
    await prisma.membership.create({ data: { userId: outsider.id, workspaceId: other.id, status: "active" } });

    team = await prisma.team.create({
      data: { workspaceId: fx.workspace.id, name: "Platform", icon: "x", iconBg: "x", iconColor: "x", healthColor: "x", collab: "x", knowColor: "x", focus: "x", focusBg: "x", focusColor: "x" },
    });
  });
  afterAll(async () => {
    if (other) {
      await prisma.user.deleteMany({ where: { id: { in: [guest.id, outsider.id, leaver.id] } } });
      await prisma.workspace.delete({ where: { id: other.id } });
    }
    await fx?.cleanup();
  });

  it("activeMemberWhere: memberships plus legacy home users, minus deactivated", async () => {
    const ids = (await prisma.user.findMany({ where: activeMemberWhere(fx.workspace.id), select: { id: true } })).map((u) => u.id);
    expect(ids).toContain(guest.id);
    expect(ids).toContain(fx.users.dev.id); // legacy: no membership rows, home is here
    expect(ids).not.toContain(leaver.id);
    expect(ids).not.toContain(outsider.id);
    expect(ids).toHaveLength(5);
  });

  it("teams accept active members from any home workspace, and refuse everyone else", async () => {
    actAs(fx.users.admin);
    const ok = await addMembers(post({ userIds: [guest.id, fx.users.dev.id] }), { params: Promise.resolve({ id: team.id }) });
    expect(ok.status).toBe(200);
    expect((await ok.json()).data.added).toBe(2);
    for (const who of [leaver, outsider]) {
      const res = await addMembers(post({ userIds: [who.id] }), { params: Promise.resolve({ id: team.id }) });
      expect(res.status).toBe(400);
    }
    // Needs teams:manage.
    actAs(fx.users.dev);
    expect((await addMembers(post({ userIds: [guest.id] }), { params: Promise.resolve({ id: team.id }) })).status).toBe(403);
  });

  it("team changes are audited in the hash chain", async () => {
    actAs(fx.users.admin);
    const res = await removeMember(new NextRequest("http://test/x", { method: "DELETE" }), { params: Promise.resolve({ id: team.id, memberId: guest.id }) });
    expect(res.status).toBe(200);
    const rows = await prisma.auditLog.findMany({ where: { workspaceId: fx.workspace.id, action: { in: ["team_members_added", "team_member_removed"] } } });
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.hash).toBeTruthy();
      expect(r.targetType).toBe("team");
      expect(r.targetId).toBe(team.id);
    }
    expect((await verifyAuditChain(fx.workspace.id)).ok).toBe(true);
  });

  it("people counts in context stats, analytics and the dashboard use memberships", async () => {
    actAs(fx.users.dev);
    const stats = await (await contextStats()).json();
    expect(stats.data.people).toBe(5);

    const a = await (await analytics(new NextRequest("http://test/api/analytics?days=30"))).json();
    expect(a.data.totalUsers).toBe(5);

    const data = await getDashboardData({
      userId: fx.users.dev.id,
      userName: null,
      workspaceId: fx.workspace.id,
      permissions: fx.roles.devRole.permissions,
      dateRange: "All Time",
    });
    const joined = data.activity.filter((a) => a.iconType === "UserPlus").map((a) => a.title);
    expect(joined).toContain("Guest joined");
    expect(joined.join(" ")).not.toContain("Leaver");
  });

  it("the dashboard uses the reader's role in this workspace, not their home role", async () => {
    // The guest has no role at home; their Finance membership here shares the Finance Drive with them.
    const data = await getDashboardData({
      userId: guest.id,
      userName: "Guest",
      workspaceId: fx.workspace.id,
      permissions: fx.roles.financeRole.permissions,
      dateRange: "All Time",
    });
    expect((data.sources ?? []).map((s) => s.id)).toContain(fx.sources.adminDriveFinance.id);
  });
});
