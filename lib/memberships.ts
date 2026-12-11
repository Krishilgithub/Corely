/**
 * Workspace memberships (ENT-31). A user can belong to several workspaces; each membership has
 * its own role and status. The workspace a request acts in is the session's workspace
 * (sessions.workspace_id), and auth() takes the role from the membership (lib/session.ts).
 *
 * users.workspace_id / users.role_id stay as the user's "home" workspace and role for older code
 * that reads them straight from the database. This file keeps them pointing at a workspace the
 * user is still an active member of.
 *
 * Membership.status: active | deactivated ("invited" is reserved; invites create active members).
 */
import type { Prisma, WorkspaceRole } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasAllPermissions, hasPermission, Permissions } from "@/lib/rbac";
import { isDemoSettings } from "@/lib/demo/flags";

export type MembershipStatus = "active" | "invited" | "deactivated";

/**
 * Value for the legacy users.role column. Several routes still treat role === "admin" as full
 * access, so it must follow the workspace role: only a role with every permission counts as "admin".
 */
export function legacyRoleFor(permissions: unknown): "admin" | "member" {
  return hasAllPermissions(permissions, Object.values(Permissions)) ? "admin" : "member";
}

/** The user fields needed to decide whether someone can manage members. */
export type MemberLike = {
  role: string;
  roleId: string | null;
  workspaceRole: { permissions: unknown } | null;
};

/** True when this member can manage members (teams:manage or members:manage; legacy admins without a role too). */
export function canManageMembers(user: MemberLike): boolean {
  if (user.role === "admin" && !user.roleId) return true;
  const perms = user.workspaceRole?.permissions;
  return hasPermission(perms, Permissions.TEAMS_MANAGE) || hasPermission(perms, Permissions.MEMBERS_MANAGE);
}

/** A workspace member as the admin routes see it. `membershipId` is null for legacy rows. */
export interface WorkspaceMember {
  userId: string;
  membershipId: string | null;
  name: string | null;
  email: string;
  avatarUrl: string | null;
  role: string;
  roleId: string | null;
  workspaceRole: Pick<WorkspaceRole, "id" | "name" | "permissions"> | null;
  status: MembershipStatus;
  joinedAt: Date;
  mfaEnabled: boolean;
  lastLoginAt: Date | null;
}

const roleSelect = { id: true, name: true, permissions: true } as const;

/**
 * Everyone in a workspace: its memberships, plus "legacy" users whose home workspace it is and who
 * have no membership row at all (created by code that predates memberships).
 */
export async function listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMember[]> {
  const [memberships, legacy] = await Promise.all([
    prisma.membership.findMany({
      where: { workspaceId },
      include: {
        role: { select: roleSelect },
        user: {
          select: { id: true, name: true, email: true, avatarUrl: true, role: true, workspaceId: true, mfaEnabledAt: true, lastLoginAt: true, status: true },
        },
      },
      orderBy: { createdAt: "asc" },
    }),
    prisma.user.findMany({
      where: { workspaceId, memberships: { none: {} }, status: { not: "deactivated" } },
      include: { workspaceRole: { select: roleSelect } },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  const rows: WorkspaceMember[] = memberships.map((m) => ({
    userId: m.userId,
    membershipId: m.id,
    name: m.user.name,
    email: m.user.email,
    avatarUrl: m.user.avatarUrl,
    role: m.role ? legacyRoleFor(m.role.permissions) : m.user.workspaceId === workspaceId ? m.user.role : "member",
    roleId: m.roleId,
    workspaceRole: m.role,
    // A user deactivated everywhere is deactivated here too.
    status: m.user.status === "deactivated" ? "deactivated" : (m.status as MembershipStatus),
    joinedAt: m.createdAt,
    mfaEnabled: Boolean(m.user.mfaEnabledAt),
    lastLoginAt: m.user.lastLoginAt,
  }));
  for (const u of legacy) {
    rows.push({
      userId: u.id,
      membershipId: null,
      name: u.name,
      email: u.email,
      avatarUrl: u.avatarUrl,
      role: u.role,
      roleId: u.roleId,
      workspaceRole: u.workspaceRole,
      status: "active",
      joinedAt: u.createdAt,
      mfaEnabled: Boolean(u.mfaEnabledAt),
      lastLoginAt: u.lastLoginAt,
    });
  }
  return rows;
}

/** One member of a workspace, or null when they aren't in it. */
export async function findWorkspaceMember(workspaceId: string, userId: string): Promise<WorkspaceMember | null> {
  const all = await listWorkspaceMembers(workspaceId);
  return all.find((m) => m.userId === userId) ?? null;
}

/** Active people in the workspace who can still manage members. */
export async function countMemberManagers(workspaceId: string): Promise<number> {
  const members = await listWorkspaceMembers(workspaceId);
  return members.filter((m) => m.status === "active" && canManageMembers(m)).length;
}

/** Active seats used in a workspace. */
export async function countActiveMembers(workspaceId: string): Promise<number> {
  const members = await listWorkspaceMembers(workspaceId);
  return members.filter((m) => m.status === "active").length;
}

/**
 * The membership row for (user, workspace). For a legacy user (no membership rows at all) whose
 * home workspace this is, the row is created from users.role_id first, so callers can update it.
 */
export async function ensureMembershipRow(userId: string, workspaceId: string) {
  const existing = await prisma.membership.findUnique({ where: { userId_workspaceId: { userId, workspaceId } } });
  if (existing) return existing;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { workspaceId: true, roleId: true, status: true, _count: { select: { memberships: true } } },
  });
  if (!user || user.workspaceId !== workspaceId || user._count.memberships > 0) return null;
  return prisma.membership.upsert({
    where: { userId_workspaceId: { userId, workspaceId } },
    create: { userId, workspaceId, roleId: user.roleId, status: user.status === "deactivated" ? "deactivated" : "active" },
    update: {},
  });
}

/** Workspaces a user can switch to (active memberships), with their role in each. */
export async function listUserWorkspaces(userId: string) {
  const [user, memberships] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, include: { workspace: true, workspaceRole: true, _count: { select: { memberships: true } } } }),
    prisma.membership.findMany({
      where: { userId, status: "active" },
      include: { workspace: true, role: { select: { id: true, name: true } } },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  const list = memberships.map((m) => ({
    id: m.workspace.id,
    name: m.workspace.name,
    slug: m.workspace.slug,
    plan: m.workspace.plan,
    logoUrl: m.workspace.logoUrl,
    roleName: m.role?.name ?? "Member",
    isHome: user?.workspaceId === m.workspaceId,
    demo: isDemoSettings(m.workspace.settings),
  }));
  if (user && user._count.memberships === 0 && user.status !== "deactivated") {
    list.push({
      id: user.workspace.id,
      name: user.workspace.name,
      slug: user.workspace.slug,
      plan: user.workspace.plan,
      logoUrl: user.workspace.logoUrl,
      roleName: user.workspaceRole?.name ?? (user.role === "admin" ? "Admin" : "Member"),
      isHome: true,
      demo: isDemoSettings(user.workspace.settings),
    });
  }
  return list;
}

/** The last workspace the user switched to, if they are still an active member of it. */
function lastWorkspaceIdFrom(preferences: unknown): string | null {
  if (preferences && typeof preferences === "object" && !Array.isArray(preferences)) {
    const v = (preferences as Record<string, unknown>).lastWorkspaceId;
    if (typeof v === "string") return v;
  }
  return null;
}

/**
 * Which workspace a sign-in lands in: the one the user last switched to, else their home workspace,
 * else their oldest active membership. Null when they have no active membership (deactivated).
 */
export async function pickSignInWorkspace(user: {
  id: string;
  workspaceId: string;
  status: string;
  preferences?: unknown;
}): Promise<string | null> {
  if (user.status === "deactivated") return null;
  const memberships = await prisma.membership.findMany({
    where: { userId: user.id },
    select: { workspaceId: true, status: true },
    orderBy: { createdAt: "asc" },
  });
  if (memberships.length === 0) return user.workspaceId; // legacy row
  const active = memberships.filter((m) => m.status === "active").map((m) => m.workspaceId);
  if (active.length === 0) return null;
  const last = lastWorkspaceIdFrom(user.preferences);
  if (last && active.includes(last)) return last;
  if (active.includes(user.workspaceId)) return user.workspaceId;
  return active[0];
}

/** Remembers the workspace a user switched to, so their next sign-in lands there. */
export async function rememberLastWorkspace(userId: string, workspaceId: string, preferences: unknown) {
  const base = preferences && typeof preferences === "object" && !Array.isArray(preferences) ? (preferences as Record<string, unknown>) : {};
  await prisma.user.update({
    where: { id: userId },
    data: { preferences: { ...base, lastWorkspaceId: workspaceId } as Prisma.InputJsonValue },
  });
}

/**
 * Keeps users.workspace_id/role_id/role on a workspace the user is still an active member of
 * (after they leave or are removed from their home workspace). Returns the new home id, or null
 * when they have no active membership left.
 */
export async function rehomeUser(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { workspaceId: true } });
  if (!user) return null;
  const active = await prisma.membership.findMany({
    where: { userId, status: "active" },
    include: { role: { select: { permissions: true } } },
    orderBy: { createdAt: "asc" },
  });
  if (active.length === 0) return null;
  const home = active.find((m) => m.workspaceId === user.workspaceId) ?? active[0];
  await prisma.user.update({
    where: { id: userId },
    data: { workspaceId: home.workspaceId, roleId: home.roleId, role: legacyRoleFor(home.role?.permissions) },
  });
  return home.workspaceId;
}

/** Sets a member's role in a workspace, keeping the legacy user columns in step for their home workspace. */
export async function setMemberRole(workspaceId: string, userId: string, role: { id: string; permissions: unknown }) {
  const row = await ensureMembershipRow(userId, workspaceId);
  if (row) await prisma.membership.update({ where: { id: row.id }, data: { roleId: role.id } });
  await prisma.user.updateMany({
    where: { id: userId, workspaceId },
    data: { roleId: role.id, role: legacyRoleFor(role.permissions) },
  });
}

/** Signs out every session of a user (all workspaces). Same as revokeAllSessions in lib/session.ts. */
async function revokeAllUserSessions(userId: string): Promise<void> {
  await prisma.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}

/** Signs out every session of this user in this workspace. */
export async function revokeWorkspaceSessions(userId: string, workspaceId: string): Promise<number> {
  const res = await prisma.session.updateMany({
    where: { userId, workspaceId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return res.count;
}

/**
 * Deactivates a member (ENT-09): their membership is marked deactivated and their sessions in the
 * workspace are revoked. When it was their only active workspace, the account itself is deactivated
 * (users.status), which blocks every sign-in. Returns whether the whole account was deactivated.
 */
export async function deactivateMember(workspaceId: string, userId: string): Promise<{ accountDeactivated: boolean }> {
  const row = await ensureMembershipRow(userId, workspaceId);
  if (!row) throw new Error("Member not found");
  await prisma.membership.update({ where: { id: row.id }, data: { status: "deactivated" } });
  await revokeWorkspaceSessions(userId, workspaceId);
  const otherActive = await prisma.membership.count({ where: { userId, status: "active", NOT: { workspaceId } } });
  if (otherActive === 0) {
    await prisma.user.update({ where: { id: userId }, data: { status: "deactivated", deactivatedAt: new Date() } });
    await revokeAllUserSessions(userId);
    return { accountDeactivated: true };
  }
  await rehomeUser(userId);
  return { accountDeactivated: false };
}

/** Reactivates a member. Callers check the seat limit first. */
export async function reactivateMember(workspaceId: string, userId: string): Promise<void> {
  const row = await ensureMembershipRow(userId, workspaceId);
  if (!row) throw new Error("Member not found");
  await prisma.membership.update({ where: { id: row.id }, data: { status: "active" } });
  await prisma.user.updateMany({
    where: { id: userId, status: "deactivated" },
    data: { status: "active", deactivatedAt: null, failedLoginCount: 0, lockedUntil: null },
  });
  // If the account had been re-homed elsewhere this is fine; if it had none, home it here.
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { workspaceId: true } });
  if (user) {
    const homeActive = await prisma.membership.count({ where: { userId, workspaceId: user.workspaceId, status: "active" } });
    if (homeActive === 0) await rehomeUser(userId);
  }
}

/**
 * Takes a user out of a workspace. Deletes the membership, their sessions there, and their place
 * in the workspace's teams. When it was their last workspace the account is deactivated (not
 * deleted, so sources and history they own stay attributable); otherwise they are re-homed.
 */
export async function removeMembership(workspaceId: string, userId: string): Promise<{ accountDeactivated: boolean }> {
  const row = await ensureMembershipRow(userId, workspaceId);
  if (row) await prisma.membership.delete({ where: { id: row.id } });
  await revokeWorkspaceSessions(userId, workspaceId);
  const teams = await prisma.team.findMany({
    where: { workspaceId, users: { some: { id: userId } } },
    select: { id: true },
  });
  for (const t of teams) {
    await prisma.team.update({
      where: { id: t.id },
      data: { users: { disconnect: { id: userId } }, members: { decrement: 1 } },
    });
  }
  const home = await rehomeUser(userId);
  if (!home) {
    await prisma.user.update({ where: { id: userId }, data: { status: "deactivated", deactivatedAt: new Date() } });
    await revokeAllUserSessions(userId);
    return { accountDeactivated: true };
  }
  return { accountDeactivated: false };
}

/** Adds (or re-activates) a membership. Callers check the seat limit and permissions first. */
export async function addMembership(userId: string, workspaceId: string, roleId: string | null) {
  const membership = await prisma.membership.upsert({
    where: { userId_workspaceId: { userId, workspaceId } },
    create: { userId, workspaceId, roleId, status: "active" },
    update: { roleId, status: "active" },
  });
  await prisma.user.updateMany({
    where: { id: userId, status: "deactivated" },
    data: { status: "active", deactivatedAt: null },
  });
  // A user with no other active workspace makes this one home.
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { workspaceId: true } });
  if (user && user.workspaceId !== workspaceId) {
    const homeActive = await prisma.membership.count({ where: { userId, workspaceId: user.workspaceId, status: "active" } });
    if (homeActive === 0) await rehomeUser(userId);
  }
  return membership;
}

/**
 * Role and workspace of a user inside one workspace, in the shape the sign-in responses and
 * /api/users/me use (roleName, permissions). Same rules as userInWorkspace in lib/session.ts.
 */
export async function userInWorkspaceSummary(userId: string, workspaceId: string) {
  const [user, membership] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { workspace: true, workspaceRole: true } }),
    prisma.membership.findUnique({ where: { userId_workspaceId: { userId, workspaceId } }, include: { workspace: true, role: true } }),
  ]);
  if (membership) {
    const sameAsHome = membership.workspaceId === user.workspaceId && membership.roleId === user.roleId;
    const role = sameAsHome ? user.role : membership.role ? legacyRoleFor(membership.role.permissions) : "member";
    return {
      role,
      roleId: membership.roleId,
      roleName: membership.role?.name || (role === "admin" ? "Admin" : "Member"),
      permissions: (membership.role?.permissions as unknown) ?? [],
      workspace: membership.workspace,
    };
  }
  return {
    role: user.role,
    roleId: user.roleId,
    roleName: user.workspaceRole?.name || (user.role === "admin" ? "Admin" : "Member"),
    permissions: (user.workspaceRole?.permissions as unknown) ?? [],
    workspace: user.workspace,
  };
}
