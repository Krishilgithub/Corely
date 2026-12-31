/**
 * SCIM 2.0 provisioning (RFC 7643/7644) for Okta, Entra ID, OneLogin, JumpCloud… (ENT-07).
 *
 * - Auth: `Authorization: Bearer scim_…`, a ScimToken of the workspace (only its sha256 is stored).
 * - Users are the workspace's members (memberships); `id` is the Noviant user id, `userName` the email.
 *   `active: false` deactivates the member (sessions revoked, sign-in blocked); DELETE removes them.
 * - Groups are Teams; `id` is the team id, `externalId` the IdP's group id.
 * - The IdP's externalId for a user is kept per workspace in external_identities (provider
 *   "scim:<workspaceId>"), because one Noviant account can be provisioned by several workspaces.
 * - Responses are raw SCIM JSON (application/scim+json), not Noviant's { success, data } envelope,
 *   because IdP clients expect the protocol's own format.
 */
import type { Team } from "@prisma/client";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { rateLimit, sha256 } from "@/lib/rate-limit";
import type { WorkspaceMember } from "@/lib/memberships";

export const SCIM_USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
export const SCIM_GROUP_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Group";
export const SCIM_LIST_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
export const SCIM_ERROR_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:Error";
export const SCIM_PATCH_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
export const MAX_PAGE = 200;

export function scimJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/scim+json; charset=utf-8" } });
}

export function scimError(status: number, detail: string, scimType?: string): Response {
  return scimJson({ schemas: [SCIM_ERROR_SCHEMA], status: String(status), detail, ...(scimType ? { scimType } : {}) }, status);
}

/**
 * Checks the bearer token. Returns the workspace it belongs to, or a SCIM 401/429 response.
 * The guard every /api/scim/v2 handler calls first.
 */
export async function requireScimToken(request: Request): Promise<{ workspaceId: string; tokenId: string } | Response> {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match || match[1].length > 200) return scimError(401, "Missing or malformed bearer token");
  const row = await prisma.scimToken.findUnique({ where: { tokenHash: sha256(match[1]) } });
  if (!row || row.revokedAt) return scimError(401, "Invalid or revoked SCIM token");
  const limited = await rateLimit({ key: `scim:${row.id}`, limit: 600, windowSec: 60 });
  if (!limited.success) return scimError(429, "Too many requests");
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    await prisma.scimToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
  }
  return { workspaceId: row.workspaceId, tokenId: row.id };
}

export function scimProvider(workspaceId: string): string {
  return `scim:${workspaceId}`;
}

// ── Filters and paging ──

export interface ScimFilter {
  attribute: string;
  value: string;
}

/**
 * The subset of RFC 7644 filters IdPs send for lookups: `<attr> eq "<value>"`
 * (userName, externalId, emails.value, emails[type eq "work"].value, displayName, id).
 * Returns null when there is no filter; throws for one we don't support.
 */
export function parseFilter(filter: string | null): ScimFilter | null {
  if (!filter || !filter.trim()) return null;
  const m = /^\s*([A-Za-z.]+(?:\[[^\]]*\])?(?:\.[A-Za-z]+)?)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i.exec(filter);
  if (!m) throw new Error("Only `attribute eq \"value\"` filters are supported");
  const attribute = m[1].toLowerCase().replace(/\[[^\]]*\]/, "");
  return { attribute, value: m[2].replace(/\\(.)/g, "$1") };
}

export function paging(url: URL): { startIndex: number; count: number } {
  const start = Number.parseInt(url.searchParams.get("startIndex") ?? "1", 10);
  const count = Number.parseInt(url.searchParams.get("count") ?? String(MAX_PAGE), 10);
  return {
    startIndex: Number.isFinite(start) && start > 0 ? start : 1,
    count: Number.isFinite(count) ? Math.max(0, Math.min(MAX_PAGE, count)) : MAX_PAGE,
  };
}

export function listResponse(resources: unknown[], total: number, startIndex: number) {
  return { schemas: [SCIM_LIST_SCHEMA], totalResults: total, startIndex, itemsPerPage: resources.length, Resources: resources };
}

// ── Users ──

export function splitName(name: string | null): { givenName: string; familyName: string } {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  return { givenName: parts[0] ?? "", familyName: parts.slice(1).join(" ") };
}

export function userResource(
  m: WorkspaceMember,
  extra: { externalId: string | null; groups: { id: string; name: string }[]; createdAt: Date; updatedAt?: Date | null }
) {
  const { givenName, familyName } = splitName(m.name);
  return {
    schemas: [SCIM_USER_SCHEMA],
    id: m.userId,
    ...(extra.externalId ? { externalId: extra.externalId } : {}),
    userName: m.email,
    name: { formatted: m.name ?? "", givenName, familyName },
    displayName: m.name ?? m.email,
    emails: [{ value: m.email, type: "work", primary: true }],
    active: m.status === "active",
    groups: extra.groups.map((g) => ({ value: g.id, display: g.name, $ref: appUrl(`/api/scim/v2/Groups/${g.id}`) })),
    meta: {
      resourceType: "User",
      created: extra.createdAt.toISOString(),
      lastModified: (extra.updatedAt ?? extra.createdAt).toISOString(),
      location: appUrl(`/api/scim/v2/Users/${m.userId}`),
    },
  };
}

/** The IdP's externalId for each user, for this workspace. */
export async function externalIdsFor(workspaceId: string, userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await prisma.externalIdentity.findMany({
    where: { provider: scimProvider(workspaceId), userId: { in: userIds } },
    select: { userId: true, externalId: true },
  });
  return new Map(rows.map((r) => [r.userId, r.externalId]));
}

/** Teams (groups) of this workspace each user is in. */
export async function groupsFor(workspaceId: string, userIds: string[]): Promise<Map<string, { id: string; name: string }[]>> {
  const map = new Map<string, { id: string; name: string }[]>();
  if (userIds.length === 0) return map;
  const teams = await prisma.team.findMany({
    where: { workspaceId, users: { some: { id: { in: userIds } } } },
    select: { id: true, name: true, users: { where: { id: { in: userIds } }, select: { id: true } } },
  });
  for (const t of teams) for (const u of t.users) map.set(u.id, [...(map.get(u.id) ?? []), { id: t.id, name: t.name }]);
  return map;
}

/** Sets (or clears) the per-workspace externalId of a user. */
export async function setExternalId(workspaceId: string, userId: string, externalId: string | null | undefined) {
  if (externalId === undefined) return;
  const provider = scimProvider(workspaceId);
  await prisma.externalIdentity.deleteMany({ where: { provider, userId } });
  if (externalId) {
    await prisma.externalIdentity.deleteMany({ where: { provider, externalId } });
    await prisma.externalIdentity.create({ data: { provider, userId, externalId: externalId.slice(0, 256) } });
    await prisma.user.updateMany({ where: { id: userId, externalId: null }, data: { externalId: externalId.slice(0, 256) } });
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The email of a SCIM user payload: userName when it is an address, else the primary email. */
export function emailFromScim(body: Record<string, unknown>): string | null {
  const userName = typeof body.userName === "string" ? body.userName.trim() : "";
  if (EMAIL_RE.test(userName)) return userName.toLowerCase();
  const emails = Array.isArray(body.emails) ? (body.emails as Record<string, unknown>[]) : [];
  const primary = emails.find((e) => e?.primary === true) ?? emails.find((e) => e?.type === "work") ?? emails[0];
  const v = typeof primary?.value === "string" ? primary.value.trim() : "";
  return EMAIL_RE.test(v) ? v.toLowerCase() : null;
}

/** Display name from a SCIM user payload. */
export function nameFromScim(body: Record<string, unknown>): string | null {
  if (typeof body.displayName === "string" && body.displayName.trim()) return body.displayName.trim().slice(0, 100);
  const name = body.name as Record<string, unknown> | undefined;
  if (name && typeof name === "object") {
    if (typeof name.formatted === "string" && name.formatted.trim()) return name.formatted.trim().slice(0, 100);
    const full = [name.givenName, name.familyName].filter((v) => typeof v === "string" && v.trim()).join(" ");
    if (full) return full.slice(0, 100);
  }
  return null;
}

/** SCIM booleans arrive as true/false or, from Entra ID, "True"/"False". */
export function scimBool(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
  }
  return undefined;
}

export interface PatchOp {
  op: string;
  path?: string;
  value?: unknown;
}

export function patchOps(body: unknown): PatchOp[] | null {
  const ops = (body as { Operations?: unknown })?.Operations;
  if (!Array.isArray(ops)) return null;
  const out: PatchOp[] = [];
  for (const o of ops) {
    if (!o || typeof o !== "object" || typeof (o as PatchOp).op !== "string") return null;
    out.push({ op: (o as PatchOp).op.toLowerCase(), path: typeof (o as PatchOp).path === "string" ? (o as PatchOp).path : undefined, value: (o as PatchOp).value });
  }
  return out;
}

// ── Groups ──

export function groupResource(team: Pick<Team, "id" | "name" | "externalId" | "createdAt" | "updatedAt">, members: { id: string; email: string; name: string | null }[]) {
  return {
    schemas: [SCIM_GROUP_SCHEMA],
    id: team.id,
    ...(team.externalId ? { externalId: team.externalId } : {}),
    displayName: team.name,
    members: members.map((u) => ({ value: u.id, display: u.name || u.email, $ref: appUrl(`/api/scim/v2/Users/${u.id}`) })),
    meta: {
      resourceType: "Group",
      created: team.createdAt.toISOString(),
      lastModified: team.updatedAt.toISOString(),
      location: appUrl(`/api/scim/v2/Groups/${team.id}`),
    },
  };
}

/** The member ids a group operation refers to: [{ value }] or a `members[value eq "id"]` path. */
export function memberIdsFrom(value: unknown, path?: string): string[] {
  const ids: string[] = [];
  if (Array.isArray(value)) {
    for (const v of value) if (v && typeof v === "object" && typeof (v as { value?: unknown }).value === "string") ids.push((v as { value: string }).value);
  }
  const m = path ? /members\[\s*value\s+eq\s+"([^"]+)"\s*\]/i.exec(path) : null;
  if (m) ids.push(m[1]);
  return ids;
}

/** Fields a new Team needs (the schema still requires display columns the UI doesn't use). */
export function newTeamData(workspaceId: string, name: string, externalId: string | null) {
  return {
    workspaceId,
    name: name.slice(0, 100),
    externalId,
    members: 0,
    icon: "Users",
    iconBg: "#eff6ff",
    iconColor: "#3b82f6",
    health: 100,
    healthColor: "#10b981",
    collab: "Good",
    know: 100,
    knowColor: "#10b981",
    actions: 0,
    actionsTrend: 0,
    focus: "General",
    focusBg: "#f5f3ff",
    focusColor: "#8b5cf6",
    isUp: true,
  };
}
