/**
 * Document-level access (CON-02). Connectors mirror who may open each document in its tool:
 *
 *   documents.acl_mode   source     → anyone who can see the source (the source's visibility decides)
 *                        public     → same as source (e.g. "anyone with the link" in Drive)
 *                        restricted → only the source's owner and the principals in document_access
 *   document_access      (document_id, principal_type, principal_id, provider)
 *                        principal_type: email | domain | external_user | external_group | anyone_in_workspace
 *
 * A Noviant user holds these principals (getUserPrincipals):
 *   - email:          their login email, plus every email on their ExternalIdentity rows (OAuth accounts
 *                     they connected, and alternate work emails they verified with a code: provider "email")
 *   - domain:         the domain of each of those emails
 *   - external_user:  (provider, externalId) of each ExternalIdentity (GitHub logins lower-cased, matching the
 *                     connector; SSO/SCIM directory ids are not principals)
 *   - anyone_in_workspace: everyone who can see the source
 *   - external_group: (provider, groupId) of every group in external_group_members (this workspace)
 *                     that lists one of the user's emails (member_type "email") or one of their
 *                     provider accounts for the same provider (member_type "external_user").
 *                     Connectors store group memberships flattened (nested groups expanded) with
 *                     the same ids they use in document_access (see learning/51-platform-integration.md).
 *
 * A document is readable when its source is readable (lib/source-access.ts) AND
 * (acl_mode <> 'restricted' OR the user owns the source OR a document_access row matches).
 *
 * Use `documentAclSql` inside raw SQL (retrieval) and `documentAclWhere` in Prisma queries. Both are
 * applied in the WHERE clause, before ORDER BY / LIMIT, so a restricted document can never take a
 * slot and then be dropped. Indexes: prisma/sql/030_document_access.sql.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { getVisibleSourceIds, type AccessUser } from "./source-access";

/** Provider name used for alternate emails a user verified with a code. */
export const VERIFIED_EMAIL_PROVIDER = "email";

export interface ExternalPrincipal {
  provider: string;
  id: string;
}

export interface UserPrincipals {
  userId: string;
  /** Lower-cased emails. */
  emails: string[];
  /** Lower-cased email domains. */
  domains: string[];
  /** Provider accounts (provider "email" rows are emails, not listed here). */
  externalUsers: ExternalPrincipal[];
}

/** Everything a query needs to apply document ACLs for one reader. */
export interface DocumentAccessContext {
  userId: string;
  workspaceId: string;
  /** Sources the reader may read (already narrowed by any request filter). */
  sourceIds: string[];
  /** Sources the reader connected: they see every document in them. */
  ownedSourceIds: string[];
  principals: UserPrincipals;
  /**
   * Groups (in this workspace) the reader belongs to, for Prisma filters (documentAclWhere), which
   * cannot express the EXISTS over external_group_members that documentAclSql uses. Absent = none
   * (contexts built by hand, e.g. API keys or workspace-public bot answers, hold no group grants).
   */
  groups?: ExternalPrincipal[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Providers whose user ids are compared case-insensitively (GitHub logins: connectors store them lower-cased). */
const CASE_INSENSITIVE_PROVIDERS = new Set(["github"]);

/**
 * Identities that are not tool accounts: SSO subjects ("sso:<connection>") and SCIM ids ("scim:<workspace>").
 * They are managed by the identity provider, are not document principals, and users can't unlink them.
 */
export function isDirectoryIdentity(provider: string): boolean {
  return provider.startsWith("sso:") || provider.startsWith("scim:");
}

export function normalizeEmail(value: string | null | undefined): string | null {
  const e = (value ?? "").trim().toLowerCase();
  return EMAIL_RE.test(e) && e.length <= 320 ? e : null;
}

export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  const d = at >= 0 ? email.slice(at + 1).trim().toLowerCase() : "";
  return d && d.includes(".") ? d : null;
}

/**
 * Pure: the principals held by a user with this login email and these identities.
 * Exported for tests; use getUserPrincipals in code.
 */
export function derivePrincipals(
  userId: string,
  email: string | null | undefined,
  identities: Array<{ provider: string; externalId: string; email?: string | null }>
): UserPrincipals {
  const emails = new Set<string>();
  const externalUsers = new Map<string, ExternalPrincipal>();
  const primary = normalizeEmail(email);
  if (primary) emails.add(primary);
  for (const ident of identities) {
    const provider = ident.provider.trim().toLowerCase();
    if (!provider || !ident.externalId?.trim() || isDirectoryIdentity(provider)) continue;
    if (provider === VERIFIED_EMAIL_PROVIDER) {
      const e = normalizeEmail(ident.externalId);
      if (e) emails.add(e);
      continue;
    }
    const id = CASE_INSENSITIVE_PROVIDERS.has(provider) ? ident.externalId.trim().toLowerCase() : ident.externalId.trim();
    externalUsers.set(`${provider}\u0000${id}`, { provider, id });
    const e = normalizeEmail(ident.email);
    if (e) emails.add(e);
  }
  const domains = new Set<string>();
  for (const e of emails) {
    const d = emailDomain(e);
    if (d) domains.add(d);
  }
  return { userId, emails: [...emails], domains: [...domains], externalUsers: [...externalUsers.values()] };
}

/** The principals a Noviant user holds: their email, its domain and their connected accounts. */
export async function getUserPrincipals(userId: string): Promise<UserPrincipals> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, externalIdentities: { select: { provider: true, externalId: true, email: true } } },
  });
  if (!user) return { userId, emails: [], domains: [], externalUsers: [] };
  return derivePrincipals(userId, user.email, user.externalIdentities);
}

/**
 * The full read scope of one user: visible sources (narrowed by `requestedSourceIds`, which can
 * only narrow), the sources they own, and their principals.
 */
export async function getDocumentAccessContext(
  user: AccessUser,
  requestedSourceIds?: string[] | null
): Promise<DocumentAccessContext> {
  const [visible, owned, principals] = await Promise.all([
    getVisibleSourceIds(user),
    prisma.source.findMany({ where: { workspaceId: user.workspaceId, userId: user.id }, select: { id: true } }),
    getUserPrincipals(user.id),
  ]);
  const groups = await getUserGroups(user.workspaceId, principals);
  let sourceIds = visible;
  if (requestedSourceIds && requestedSourceIds.length > 0) {
    const wanted = new Set(requestedSourceIds);
    sourceIds = visible.filter((id) => wanted.has(id));
  }
  return {
    userId: user.id,
    workspaceId: user.workspaceId,
    sourceIds,
    ownedSourceIds: owned.map((s) => s.id),
    principals,
    groups,
  };
}

/** SQL: true when group-member row `alias` lists one of the reader's emails or same-provider accounts. */
function groupMemberMatchSql(alias: string, p: UserPrincipals): Prisma.Sql {
  const g = Prisma.raw(alias);
  return Prisma.sql`(
    (${g}.member_type = 'email' AND ${g}.member_id = ANY(${p.emails}::text[]))
    OR (${g}.member_type = 'external_user'
        AND (${g}.provider, CASE WHEN ${g}.provider = 'github' THEN lower(${g}.member_id) ELSE ${g}.member_id END)
            IN (SELECT * FROM unnest(${p.externalUsers.map((u) => u.provider)}::text[], ${p.externalUsers.map((u) => u.id)}::text[])))
  )`;
}

/**
 * The groups in this workspace that list one of the user's principals (email or provider account).
 * Uses idx_external_group_members_email and (workspace_id, provider, member_id).
 */
export async function getUserGroups(workspaceId: string, principals: UserPrincipals): Promise<ExternalPrincipal[]> {
  if (principals.emails.length === 0 && principals.externalUsers.length === 0) return [];
  const rows = await prisma.$queryRaw<Array<{ provider: string; group_id: string }>>`
    SELECT DISTINCT g.provider, g.group_id FROM external_group_members g
    WHERE g.workspace_id = ${workspaceId}::uuid AND ${groupMemberMatchSql("g", principals)}`;
  return rows.map((r) => ({ provider: r.provider, id: r.group_id }));
}

/**
 * SQL that is true when the reader may open the document `docId` (an expression such as
 * `dc.document_id` or `d.id`), on top of the source check the caller already makes.
 * Written as NOT EXISTS over restricted documents so unrestricted documents cost one
 * partial-index probe (idx_documents_restricted) and restricted ones a primary-key probe
 * of document_access; a group grant adds a probe of external_group_members by its primary key
 * prefix (workspace_id, provider, group_id), with member_id the next key column.
 */
export function documentAclSql(ctx: Pick<DocumentAccessContext, "ownedSourceIds" | "principals">, docId: Prisma.Sql): Prisma.Sql {
  const { emails, domains, externalUsers } = ctx.principals;
  const providers = externalUsers.map((p) => p.provider);
  const ids = externalUsers.map((p) => p.id);
  return Prisma.sql`NOT EXISTS (
    SELECT 1 FROM documents acl_d
    WHERE acl_d.id = ${docId}
      AND acl_d.acl_mode = 'restricted'
      AND NOT (acl_d.source_id = ANY(${ctx.ownedSourceIds}::uuid[]))
      AND NOT EXISTS (
        SELECT 1 FROM document_access acl_a
        WHERE acl_a.document_id = acl_d.id
          AND (
            acl_a.principal_type = 'anyone_in_workspace'
            OR (acl_a.principal_type = 'email' AND acl_a.principal_id = ANY(${emails}::text[]))
            OR (acl_a.principal_type = 'domain' AND acl_a.principal_id = ANY(${domains}::text[]))
            OR (acl_a.principal_type = 'external_user'
                AND (acl_a.provider, CASE WHEN acl_a.provider = 'github' THEN lower(acl_a.principal_id) ELSE acl_a.principal_id END)
                    IN (SELECT * FROM unnest(${providers}::text[], ${ids}::text[])))
            OR (acl_a.principal_type = 'external_group'
                AND EXISTS (
                  SELECT 1 FROM external_group_members acl_g
                  WHERE acl_g.workspace_id = acl_d.workspace_id
                    AND acl_g.provider = acl_a.provider
                    AND acl_g.group_id = acl_a.principal_id
                    AND ${groupMemberMatchSql("acl_g", ctx.principals)}
                ))
          )
      )
  )`;
}

/** Prisma filter on DocumentAccess rows matching the reader's principals and groups. */
function principalMatch(p: UserPrincipals, groups: ExternalPrincipal[] = []): Prisma.DocumentAccessWhereInput[] {
  const or: Prisma.DocumentAccessWhereInput[] = [{ principalType: "anyone_in_workspace" }];
  if (p.emails.length) or.push({ principalType: "email", principalId: { in: p.emails } });
  if (p.domains.length) or.push({ principalType: "domain", principalId: { in: p.domains } });
  for (const u of p.externalUsers) {
    or.push({
      principalType: "external_user",
      provider: u.provider,
      principalId: CASE_INSENSITIVE_PROVIDERS.has(u.provider) ? { equals: u.id, mode: "insensitive" } : u.id,
    });
  }
  const groupsByProvider = new Map<string, string[]>();
  for (const g of groups) groupsByProvider.set(g.provider, [...(groupsByProvider.get(g.provider) ?? []), g.id]);
  for (const [provider, ids] of groupsByProvider) {
    or.push({ principalType: "external_group", provider, principalId: { in: ids } });
  }
  return or;
}

/**
 * Prisma where-clause for documents the reader may open: workspace, visible source, and the ACL.
 * Combine with other filters using AND (it uses OR internally).
 */
export function documentAclWhere(ctx: DocumentAccessContext): Prisma.DocumentWhereInput {
  return {
    workspaceId: ctx.workspaceId,
    sourceId: { in: ctx.sourceIds },
    OR: [
      { aclMode: { not: "restricted" } },
      { sourceId: { in: ctx.ownedSourceIds } },
      { access: { some: { OR: principalMatch(ctx.principals, ctx.groups) } } },
    ],
  };
}

/** The subset of `documentIds` the user may open. */
export async function readableDocumentIds(user: AccessUser, documentIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(documentIds.filter((id) => typeof id === "string"))];
  if (ids.length === 0) return new Set();
  const ctx = await getDocumentAccessContext(user);
  const rows = await prisma.document.findMany({
    where: { AND: [documentAclWhere(ctx), { id: { in: ids } }] },
    select: { id: true },
  });
  return new Set(rows.map((r) => r.id));
}

/** True when the user may open this document (it exists in their workspace and passes every rule). */
export async function canReadDocument(user: AccessUser, documentId: string): Promise<boolean> {
  return (await readableDocumentIds(user, [documentId])).has(documentId);
}

/** How a document's access is described in the UI (documents dialog). */
export interface DocumentAccessSummary {
  mode: "source" | "public" | "restricted";
  /** Number of people/groups listed, for restricted documents. */
  principals: number;
}

export async function summarizeDocumentAccess(documents: Array<{ id: string; aclMode: string }>): Promise<Map<string, DocumentAccessSummary>> {
  const restricted = documents.filter((d) => d.aclMode === "restricted").map((d) => d.id);
  const counts = restricted.length
    ? await prisma.documentAccess.groupBy({ by: ["documentId"], where: { documentId: { in: restricted } }, _count: { _all: true } })
    : [];
  const byId = new Map(counts.map((c) => [c.documentId, c._count._all]));
  return new Map(
    documents.map((d) => [
      d.id,
      {
        mode: d.aclMode === "restricted" ? "restricted" : d.aclMode === "public" ? "public" : "source",
        principals: d.aclMode === "restricted" ? byId.get(d.id) ?? 0 : 0,
      },
    ])
  );
}
