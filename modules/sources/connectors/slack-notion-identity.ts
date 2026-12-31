/**
 * External identities for Slack and Notion (CON-02). An ExternalIdentity links a Noviant user to their
 * account in a tool, which is how a document restricted to "slack user U123" is matched to a person.
 *
 * Two strengths of evidence:
 *  - verified: the Noviant user signed in to the tool through OAuth (the connecting user). Always wins.
 *  - email match: a tool user whose email equals the email of a member of the SAME Noviant workspace.
 *    Never moves an identity that is already linked to someone else.
 */
import { prisma } from "@/lib/db";

export type IdentityProvider = "slack" | "notion";

/** The active member of `workspaceId` with this email (primary workspace or membership), if any. */
export async function findWorkspaceUserIdByEmail(workspaceId: string, email: string | null | undefined): Promise<string | null> {
  const normalized = email?.trim().toLowerCase();
  if (!normalized || !normalized.includes("@")) return null;
  const user = await prisma.user.findFirst({
    where: {
      email: { equals: normalized, mode: "insensitive" },
      status: "active",
      OR: [{ workspaceId }, { memberships: { some: { workspaceId, status: "active" } } }],
    },
    select: { id: true },
  });
  return user?.id ?? null;
}

export type LinkResult = "created" | "updated" | "unchanged" | "conflict";

export async function linkExternalIdentity(input: {
  userId: string;
  provider: IdentityProvider;
  externalId: string;
  email?: string | null;
  /** True when the user proved the identity (OAuth). False for an email match. */
  verified: boolean;
}, retried = false): Promise<LinkResult> {
  const externalId = input.externalId.trim();
  if (!externalId) return "unchanged";
  const email = input.email?.trim().toLowerCase() || null;
  const key = { provider_externalId: { provider: input.provider, externalId } };

  const existing = await prisma.externalIdentity.findUnique({ where: key, select: { userId: true, email: true } });
  if (!existing) {
    try {
      await prisma.externalIdentity.create({ data: { userId: input.userId, provider: input.provider, externalId, email } });
      return "created";
    } catch (err) {
      // Created concurrently (unique violation): apply the update rules once.
      if (retried) throw err;
      return linkExternalIdentity(input, true);
    }
  }
  if (existing.userId !== input.userId) {
    if (!input.verified) return "conflict";
    await prisma.externalIdentity.update({ where: key, data: { userId: input.userId, email: email ?? existing.email } });
    return "updated";
  }
  if (email && email !== existing.email) {
    await prisma.externalIdentity.update({ where: key, data: { email } });
    return "updated";
  }
  return "unchanged";
}
