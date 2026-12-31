/** SCIM User logic shared by /Users and /Users/:id. */
import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { assertWithinLimit, LimitExceededError } from "@/lib/billing/limits";
import {
  addMembership,
  canManageMembers,
  countMemberManagers,
  deactivateMember,
  findWorkspaceMember,
  legacyRoleFor,
  reactivateMember,
  type WorkspaceMember,
} from "@/lib/memberships";
import { emailAllowedForConnection, enabledConnection } from "@/lib/sso/connections";
import { defaultRoleFor } from "@/lib/sso/provision";
import {
  emailFromScim,
  externalIdsFor,
  groupsFor,
  nameFromScim,
  scimBool,
  scimError,
  setExternalId,
  userResource,
  type PatchOp,
} from "@/lib/sso/scim";

export class ScimError extends Error {
  status: number;
  scimType?: string;
  constructor(status: number, detail: string, scimType?: string) {
    super(detail);
    this.status = status;
    this.scimType = scimType;
  }
}

export function scimFailure(err: unknown, route: string): Response {
  if (err instanceof ScimError) return scimError(err.status, err.message, err.scimType);
  if (err instanceof LimitExceededError) return scimError(403, err.message);
  console.error(`${route} error:`, (err as Error)?.message);
  return scimError(500, "Internal server error");
}

/** SCIM resources for members (with externalIds and groups). */
export async function resourcesFor(workspaceId: string, members: WorkspaceMember[]) {
  const ids = members.map((m) => m.userId);
  const [ext, groups, memberships] = await Promise.all([
    externalIdsFor(workspaceId, ids),
    groupsFor(workspaceId, ids),
    prisma.membership.findMany({ where: { workspaceId, userId: { in: ids } }, select: { userId: true, updatedAt: true } }),
  ]);
  const updated = new Map(memberships.map((m) => [m.userId, m.updatedAt]));
  return members.map((m) =>
    userResource(m, { externalId: ext.get(m.userId) ?? null, groups: groups.get(m.userId) ?? [], createdAt: m.joinedAt, updatedAt: updated.get(m.userId) })
  );
}

export async function memberResource(workspaceId: string, userId: string) {
  const m = await findWorkspaceMember(workspaceId, userId);
  if (!m) return null;
  return (await resourcesFor(workspaceId, [m]))[0];
}

async function audit(workspaceId: string, action: string, details: string, targetId: string, request: Request) {
  await logAudit({ workspaceId, userId: null, action, details, targetType: "user", targetId, metadata: { via: "scim" }, request });
}

/** POST /Users: adds the person to the workspace (creating the account when needed). */
export async function createScimUser(workspaceId: string, body: Record<string, unknown>, request: Request) {
  const email = emailFromScim(body);
  if (!email) throw new ScimError(400, "userName (or a primary email) must be an email address", "invalidValue");
  const name = nameFromScim(body);
  const externalId = typeof body.externalId === "string" ? body.externalId : null;
  const active = scimBool(body.active) ?? true;

  const existing = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true } });
  if (existing && (await findWorkspaceMember(workspaceId, existing.id))) {
    throw new ScimError(409, "A user with this userName already exists in the workspace", "uniqueness");
  }

  await assertWithinLimit(workspaceId, "seats");
  const role = await defaultRoleFor({ workspaceId, defaultRoleId: (await enabledConnection(workspaceId))?.defaultRoleId ?? null });

  let userId: string;
  if (existing) {
    await addMembership(existing.id, workspaceId, role?.id ?? null);
    userId = existing.id;
  } else {
    const created = await prisma.user.create({
      data: {
        email,
        name,
        passwordHash: null,
        role: legacyRoleFor(role?.permissions),
        roleId: role?.id ?? null,
        workspaceId,
        memberships: { create: { workspaceId, roleId: role?.id ?? null, status: "active" } },
      },
    });
    userId = created.id;
  }
  await setExternalId(workspaceId, userId, externalId);
  if (!active) await deactivateMember(workspaceId, userId);
  await audit(workspaceId, "scim.user_create", `SCIM provisioned ${email}${existing ? " (existing account)" : ""}`, userId, request);
  return userId;
}

export interface UserChanges {
  active?: boolean;
  name?: string | null;
  email?: string | null;
  externalId?: string | null;
}

/** Changes from a PUT body (full replace of the attributes we store). */
export function changesFromPut(body: Record<string, unknown>): UserChanges {
  return {
    active: scimBool(body.active) ?? true,
    name: nameFromScim(body),
    email: emailFromScim(body),
    externalId: typeof body.externalId === "string" ? body.externalId : null,
  };
}

/** Changes from PATCH operations (Okta: value objects; Entra: paths with string booleans). Unknown attributes are ignored. */
export function changesFromPatch(ops: PatchOp[]): UserChanges {
  const c: UserChanges = {};
  let given: string | undefined;
  let family: string | undefined;
  const apply = (path: string, value: unknown, remove: boolean) => {
    const p = path.toLowerCase();
    if (p === "active") c.active = remove ? undefined : scimBool(value);
    else if (p === "displayname" || p === "name.formatted") c.name = remove ? null : typeof value === "string" ? value.slice(0, 100) : c.name;
    else if (p === "name.givenname") given = typeof value === "string" ? value : "";
    else if (p === "name.familyname") family = typeof value === "string" ? value : "";
    else if (p === "externalid") c.externalId = remove ? null : typeof value === "string" ? value : c.externalId;
    else if (p === "username" || /^emails(\[.*\])?(\.value)?$/.test(p)) {
      const v = Array.isArray(value) ? (value[0] as { value?: unknown })?.value : value;
      if (typeof v === "string") c.email = v.trim().toLowerCase();
    } else if (p === "name" && value && typeof value === "object") {
      const n = value as Record<string, unknown>;
      if (typeof n.givenName === "string") given = n.givenName;
      if (typeof n.familyName === "string") family = n.familyName;
      if (typeof n.formatted === "string") c.name = n.formatted.slice(0, 100);
    }
  };
  for (const op of ops) {
    if (!["add", "replace", "remove"].includes(op.op)) throw new ScimError(400, `Unsupported op "${op.op}"`, "invalidSyntax");
    if (op.path) apply(op.path, op.value, op.op === "remove");
    else if (op.value && typeof op.value === "object") {
      for (const [k, v] of Object.entries(op.value as Record<string, unknown>)) apply(k, v, op.op === "remove");
    }
  }
  if ((given !== undefined || family !== undefined) && c.name === undefined) {
    c.name = [given, family].filter((v) => v && v.trim()).join(" ").slice(0, 100) || null;
  }
  return c;
}

/** Applies user changes for SCIM PUT/PATCH. Deactivation revokes sessions (lib/memberships). */
export async function applyUserChanges(workspaceId: string, member: WorkspaceMember, c: UserChanges, request: Request) {
  if (c.email && c.email !== member.email.toLowerCase()) {
    const otherWorkspaces = await prisma.membership.count({ where: { userId: member.userId, NOT: { workspaceId } } });
    if (otherWorkspaces > 0) throw new ScimError(400, "This account belongs to other workspaces too, so its email can't be changed here", "mutability");
    if (!(await emailAllowedForConnection(c.email, { workspaceId }))) {
      throw new ScimError(400, "The new email's domain isn't verified for this workspace", "invalidValue");
    }
    const taken = await prisma.user.findFirst({ where: { email: { equals: c.email, mode: "insensitive" }, NOT: { id: member.userId } }, select: { id: true } });
    if (taken) throw new ScimError(409, "Another account already uses that email", "uniqueness");
    await prisma.user.update({ where: { id: member.userId }, data: { email: c.email } });
    await audit(workspaceId, "scim.user_update", `SCIM changed ${member.email}'s email to ${c.email}`, member.userId, request);
  }
  if (c.name !== undefined && c.name !== member.name) {
    await prisma.user.update({ where: { id: member.userId }, data: { name: c.name } });
  }
  if (c.externalId !== undefined) await setExternalId(workspaceId, member.userId, c.externalId);

  if (c.active === false && member.status === "active") {
    if (canManageMembers(member) && (await countMemberManagers(workspaceId)) <= 1) {
      throw new ScimError(409, "This is the workspace's last member manager; make someone else an admin in Noviant first", "mutability");
    }
    const { accountDeactivated } = await deactivateMember(workspaceId, member.userId);
    await audit(workspaceId, "scim.user_deactivate", `SCIM deactivated ${member.email}${accountDeactivated ? " (signed out everywhere)" : ""}`, member.userId, request);
  } else if (c.active === true && member.status !== "active") {
    await assertWithinLimit(workspaceId, "seats");
    await reactivateMember(workspaceId, member.userId);
    await audit(workspaceId, "scim.user_reactivate", `SCIM reactivated ${member.email}`, member.userId, request);
  }
}
