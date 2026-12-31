/**
 * Who an SSO sign-in is, in Noviant (ENT-07): finds the user (by the IdP's subject, then by email),
 * makes sure they are an active member of the connection's workspace, and creates the account or
 * membership on first sign-in when just-in-time provisioning is on (with the connection's default
 * role). Only emails on the workspace's verified domains are accepted.
 */
import type { SsoConnection } from "@prisma/client";
import { prisma } from "@/lib/db";
import { assertWithinLimit } from "@/lib/billing/limits";
import { addMembership, legacyRoleFor } from "@/lib/memberships";
import { emailAllowedForConnection } from "./connections";

export type ProvisionErrorCode = "domain_not_verified" | "not_member" | "deactivated";

export class SsoProvisionError extends Error {
  code: ProvisionErrorCode;
  constructor(code: ProvisionErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface SsoIdentity {
  email: string;
  name: string | null;
  subject: string;
}

/** The provider name used for SSO subjects in external_identities. */
export function ssoProvider(connectionId: string): string {
  return `sso:${connectionId}`;
}

/** The role new SSO users get: the connection's default role, else "Viewer", else the oldest role. */
export async function defaultRoleFor(connection: Pick<SsoConnection, "workspaceId" | "defaultRoleId">) {
  if (connection.defaultRoleId) {
    const role = await prisma.workspaceRole.findFirst({ where: { id: connection.defaultRoleId, workspaceId: connection.workspaceId } });
    if (role) return role;
  }
  return (
    (await prisma.workspaceRole.findFirst({ where: { workspaceId: connection.workspaceId, name: "Viewer" }, orderBy: { createdAt: "asc" } })) ??
    (await prisma.workspaceRole.findFirst({ where: { workspaceId: connection.workspaceId }, orderBy: { createdAt: "asc" } }))
  );
}

/**
 * Resolves (and if allowed, provisions) the Noviant user for an SSO identity. Throws
 * SsoProvisionError for people who may not sign in, and LimitExceededError when a new seat
 * would go over the plan.
 */
export async function provisionSsoUser(
  connection: Pick<SsoConnection, "id" | "workspaceId" | "jitProvisioning" | "defaultRoleId">,
  identity: SsoIdentity
): Promise<{ userId: string; created: boolean; joined: boolean }> {
  const email = identity.email.trim().toLowerCase();
  if (!(await emailAllowedForConnection(email, connection))) {
    throw new SsoProvisionError(
      "domain_not_verified",
      "This email's domain isn't verified for the workspace. A workspace admin must verify it in Settings, Single sign-on."
    );
  }

  const provider = ssoProvider(connection.id);
  const linked = await prisma.externalIdentity.findUnique({
    where: { provider_externalId: { provider, externalId: identity.subject } },
    select: { userId: true },
  });
  let user = linked
    ? await prisma.user.findUnique({ where: { id: linked.userId } })
    : await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } } });

  let created = false;
  let joined = false;

  if (user) {
    const membership = await prisma.membership.findUnique({
      where: { userId_workspaceId: { userId: user.id, workspaceId: connection.workspaceId } },
    });
    const legacyMember = !membership && user.workspaceId === connection.workspaceId && (await prisma.membership.count({ where: { userId: user.id } })) === 0;
    if (membership?.status === "deactivated" || (legacyMember && user.status === "deactivated")) {
      throw new SsoProvisionError("deactivated", "Your account has been deactivated in this workspace. Ask a workspace admin to restore it.");
    }
    if (!membership && !legacyMember) {
      if (!connection.jitProvisioning) {
        throw new SsoProvisionError("not_member", "You're not a member of this workspace yet. Ask a workspace admin to invite you.");
      }
      await assertWithinLimit(connection.workspaceId, "seats");
      const role = await defaultRoleFor(connection);
      await addMembership(user.id, connection.workspaceId, role?.id ?? null);
      joined = true;
    }
    if (user.status === "deactivated" && !joined) {
      throw new SsoProvisionError("deactivated", "Your account has been deactivated. Ask a workspace admin to restore it.");
    }
    if (!user.name && identity.name) {
      user = await prisma.user.update({ where: { id: user.id }, data: { name: identity.name.slice(0, 100) } });
    }
  } else {
    if (!connection.jitProvisioning) {
      throw new SsoProvisionError("not_member", "You're not a member of this workspace yet. Ask a workspace admin to invite you.");
    }
    await assertWithinLimit(connection.workspaceId, "seats");
    const role = await defaultRoleFor(connection);
    user = await prisma.user.create({
      data: {
        email,
        name: identity.name?.slice(0, 100) || null,
        passwordHash: null, // signs in through the IdP only (or sets a password via "Forgot password")
        role: legacyRoleFor(role?.permissions),
        roleId: role?.id ?? null,
        workspaceId: connection.workspaceId,
        memberships: { create: { workspaceId: connection.workspaceId, roleId: role?.id ?? null, status: "active" } },
      },
    });
    created = true;
    joined = true;
  }

  await prisma.externalIdentity.upsert({
    where: { provider_externalId: { provider, externalId: identity.subject } },
    create: { userId: user.id, provider, externalId: identity.subject, email },
    update: { email },
  });
  await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date(), failedLoginCount: 0, lockedUntil: null },
  });
  return { userId: user.id, created, joined };
}
