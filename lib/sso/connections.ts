/**
 * SSO connections (ENT-07): which identity provider a workspace uses, how "Sign in with SSO" finds
 * it from an email address, the URLs to give the identity provider, and SSO enforcement.
 */
import type { SsoConnection } from "@prisma/client";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { legacyRoleFor } from "@/lib/memberships";
import { emailDomain } from "./domains";

export type SsoType = "oidc" | "saml";

/** The addresses an identity provider admin needs, all built from the public base URL. */
export function serviceProviderUrls(connectionId: string) {
  return {
    /** OIDC: the redirect (callback) URI to register on the IdP app. Same for every connection. */
    oidcRedirectUri: appUrl("/api/auth/sso/oidc/callback"),
    /** SAML: SP entity ID (Audience) and metadata URL. */
    samlEntityId: appUrl(`/api/auth/sso/saml/${connectionId}/metadata`),
    samlMetadataUrl: appUrl(`/api/auth/sso/saml/${connectionId}/metadata`),
    /** SAML: Assertion Consumer Service (single sign-on URL / Reply URL), HTTP-POST binding. */
    samlAcsUrl: appUrl(`/api/auth/sso/saml/${connectionId}/acs`),
    /** Where "Sign in with SSO" (or an IdP app tile, via a bookmark app) starts. */
    startUrl: appUrl(`/api/auth/sso/start?connection=${connectionId}`),
  };
}

/** A connection as the Settings UI sees it: no secrets. */
export function publicConnection(c: SsoConnection) {
  return {
    id: c.id,
    type: c.type as SsoType,
    name: c.name,
    enabled: c.enabled,
    enforce: c.enforce,
    jitProvisioning: c.jitProvisioning,
    defaultRoleId: c.defaultRoleId,
    issuer: c.issuer,
    clientId: c.clientId,
    hasClientSecret: Boolean(c.clientSecretEnc),
    samlEntityId: c.samlEntityId,
    samlSsoUrl: c.samlSsoUrl,
    hasSamlCertificate: Boolean(c.samlCertificate),
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    urls: serviceProviderUrls(c.id),
  };
}

/** The verified domain row for an email's domain, if any workspace has verified it. */
export async function verifiedDomainFor(email: string) {
  const domain = emailDomain(email);
  if (!domain) return null;
  const row = await prisma.verifiedDomain.findUnique({ where: { domain } });
  return row?.verifiedAt ? row : null;
}

/** The enabled SSO connection of a workspace (the most recently updated one when there are several). */
export async function enabledConnection(workspaceId: string): Promise<SsoConnection | null> {
  return prisma.ssoConnection.findFirst({
    where: { workspaceId, enabled: true },
    orderBy: { updatedAt: "desc" },
  });
}

/** The enabled SSO connection that "Sign in with SSO" should use for this email, if any. */
export async function connectionForEmail(email: string): Promise<SsoConnection | null> {
  const domain = await verifiedDomainFor(email);
  if (!domain) return null;
  return enabledConnection(domain.workspaceId);
}

/**
 * True when `email` belongs to a domain the connection's workspace has verified. An identity
 * provider is only trusted for its own workspace's domains: otherwise one workspace's IdP could
 * assert someone else's address and take over their account.
 */
export async function emailAllowedForConnection(email: string, connection: Pick<SsoConnection, "workspaceId">): Promise<boolean> {
  const domain = await verifiedDomainFor(email);
  return Boolean(domain && domain.workspaceId === connection.workspaceId);
}

/**
 * A "break-glass" account may still use its password when SSO is enforced, so a broken IdP can't
 * lock the workspace out: an active member whose role holds every admin permission.
 */
export async function isBreakGlassAdmin(userId: string, workspaceId: string): Promise<boolean> {
  const membership = await prisma.membership.findUnique({
    where: { userId_workspaceId: { userId, workspaceId } },
    include: { role: { select: { permissions: true } } },
  });
  if (membership) return membership.status === "active" && legacyRoleFor(membership.role?.permissions) === "admin";
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { workspaceId: true, role: true, roleId: true, workspaceRole: { select: { permissions: true } }, _count: { select: { memberships: true } } },
  });
  if (!user || user.workspaceId !== workspaceId || user._count.memberships > 0) return false;
  if (user.role === "admin" && !user.roleId) return true;
  return legacyRoleFor(user.workspaceRole?.permissions) === "admin";
}

/**
 * When SSO is enforced for this email's domain: the workspace and connection that enforce it.
 * Password sign-in (and switching into that workspace with a password session) is refused unless
 * the user is a break-glass admin of it.
 */
export async function ssoEnforcementFor(email: string): Promise<{ workspaceId: string; connection: SsoConnection } | null> {
  const domain = await verifiedDomainFor(email);
  if (!domain) return null;
  const connection = await prisma.ssoConnection.findFirst({
    where: { workspaceId: domain.workspaceId, enabled: true, enforce: true },
    orderBy: { updatedAt: "desc" },
  });
  return connection ? { workspaceId: domain.workspaceId, connection } : null;
}
