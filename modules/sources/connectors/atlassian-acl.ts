/**
 * Access mapping shared by the Jira and Confluence connectors (CON-02).
 *
 * Atlassian permissions are layered: Jira = project "Browse projects" permission, narrowed by an
 * issue security level; Confluence = space "view" permission, narrowed by the view restrictions on
 * the page and every ancestor page. Noviant mirrors each layer as a reader set and intersects them:
 *
 *   - A reader set lists Atlassian accounts (accountId, email when the profile shows it) and groups.
 *     Groups are expanded into their members (Noviant has no group-membership store, so an
 *     `external_group` principal alone matches nobody yet); a group larger than the cap
 *     (ATLASSIAN_ACL_MAX_USERS, default 1000) is not expanded.
 *   - A space/project whose readers exceed the cap, or include a group that is too big to expand, is
 *     treated as company-wide → `source` (who sees the Noviant source decides). This is the
 *     documented approximation for "everyone with product access"; smaller audiences are mirrored.
 *   - Page/issue-level restrictions are always mirrored narrowly: unexpanded groups stay as
 *     `external_group` principals (they match once a group store exists) and never widen access.
 *   - Several restricted layers intersect on account ids (a reader must pass every layer).
 *
 * Principals: `external_user` provider "atlassian" + account id, plus the account's email when
 * Atlassian returns it (most profiles hide it; the account id matches people who connected Jira or
 * Confluence themselves, see recordAtlassianIdentity).
 */
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import type { AccessPrincipal, DocumentAccessInput } from "@/modules/sources/pipeline";
import { ATLASSIAN_PROVIDER } from "./atlassian-client";

export interface AtlassianUser {
  accountId: string;
  email?: string | null;
  displayName?: string | null;
  active?: boolean;
  accountType?: string | null;
}

export function maxAclUsers(): number {
  const n = Number(process.env.ATLASSIAN_ACL_MAX_USERS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1000;
}

/** Real people only: app/bot accounts ("app") and deactivated users are not readers. */
export function isPerson(u: Partial<AtlassianUser> | null | undefined): u is AtlassianUser {
  return Boolean(u?.accountId) && u!.active !== false && (!u!.accountType || u!.accountType === "atlassian");
}

/** One permission layer: who passes it. */
export interface ReaderSet {
  users: Map<string, AtlassianUser>;
  /** Group ids granted at this layer. */
  groups: string[];
  /** Groups too large to expand (their members are NOT in `users`). */
  unexpandedGroups: string[];
}

export function emptyReaders(): ReaderSet {
  return { users: new Map(), groups: [], unexpandedGroups: [] };
}

/** Group members, fetched once per run. `null` = larger than the cap (not expanded). */
export class GroupMembers {
  private cache = new Map<string, Promise<AtlassianUser[] | null>>();
  constructor(private fetchMembers: (groupId: string, max: number) => Promise<AtlassianUser[] | null>, private max = maxAclUsers()) {}

  get(groupId: string): Promise<AtlassianUser[] | null> {
    let pending = this.cache.get(groupId);
    if (!pending) {
      pending = this.fetchMembers(groupId, this.max).catch(err => {
        // A group we may not read: treat as unexpanded (narrow), never as everyone.
        console.warn("[Atlassian] Could not list group members:", err instanceof Error ? err.message : err);
        return null;
      });
      this.cache.set(groupId, pending);
    }
    return pending;
  }
}

/** Build a reader set from listed users and groups, expanding groups through `groups`. */
export async function readersOf(input: { users?: Array<Partial<AtlassianUser>>; groupIds?: string[] }, groups: GroupMembers): Promise<ReaderSet> {
  const set = emptyReaders();
  for (const u of input.users ?? []) if (isPerson(u)) set.users.set(u.accountId, u);
  for (const gid of new Set((input.groupIds ?? []).filter(Boolean))) {
    set.groups.push(gid);
    const members = await groups.get(gid);
    if (!members) {
      set.unexpandedGroups.push(gid);
      continue;
    }
    for (const m of members) if (isPerson(m) && !set.users.has(m.accountId)) set.users.set(m.accountId, m);
  }
  return set;
}

/** Is this top layer (space / project) so broad we treat it as company-wide? */
export function isWide(set: ReaderSet, max = maxAclUsers()): boolean {
  return set.unexpandedGroups.length > 0 || set.users.size > max;
}

function principalsOf(users: Iterable<AtlassianUser>): AccessPrincipal[] {
  const out: AccessPrincipal[] = [];
  for (const u of users) {
    out.push({ type: "external_user", provider: ATLASSIAN_PROVIDER, id: u.accountId });
    if (u.email && u.email.includes("@")) out.push({ type: "email", id: u.email.toLowerCase() });
  }
  return out;
}

/**
 * Intersect restricted layers into one access value. No layers → `source`. One layer keeps its
 * groups as `external_group` principals; several layers keep only accounts present in all of them.
 * `ownerAccountId` (who connected) is always added: they own the source and see it anyway.
 */
export function combineLayers(layers: ReaderSet[], ownerAccountId?: string | null): DocumentAccessInput {
  if (layers.length === 0) return { mode: "source" };
  let users = new Map(layers[0].users);
  for (const layer of layers.slice(1)) {
    users = new Map([...users].filter(([id]) => layer.users.has(id)));
  }
  const principals = principalsOf(users.values());
  if (layers.length === 1) {
    for (const g of layers[0].groups) principals.push({ type: "external_group", provider: ATLASSIAN_PROVIDER, id: g });
  }
  if (ownerAccountId && !users.has(ownerAccountId)) principals.push({ type: "external_user", provider: ATLASSIAN_PROVIDER, id: ownerAccountId });
  return { mode: "restricted", principals };
}

/** Owner-only access, for content whose permissions could not be read (never widened). */
export function ownerOnly(ownerAccountId?: string | null): DocumentAccessInput {
  return { mode: "restricted", principals: ownerAccountId ? [{ type: "external_user", provider: ATLASSIAN_PROVIDER, id: ownerAccountId }] : [] };
}

export function accessFingerprint(a: DocumentAccessInput): string {
  const ids = (a.principals ?? []).map(p => `${p.type}:${p.provider ?? ""}:${p.id}`).sort();
  return createHash("sha256").update(`${a.mode}\u0000${ids.join("\u0001")}`).digest("hex").slice(0, 32);
}

export function readerSetKey(set: ReaderSet | null): string {
  if (!set) return "source";
  const ids = [...set.users.keys()].sort().join(",");
  return createHash("sha256").update(`${ids}|${[...set.groups].sort().join(",")}|${[...set.unexpandedGroups].sort().join(",")}`).digest("hex").slice(0, 32);
}

/** Link the connecting person's Atlassian account to their Noviant user (document matching). */
export async function recordAtlassianIdentity(userId: string, accountId: string, email?: string | null): Promise<void> {
  if (!accountId) return;
  const normalized = email && email.includes("@") ? email.trim().toLowerCase() : null;
  await prisma.externalIdentity.upsert({
    where: { provider_externalId: { provider: ATLASSIAN_PROVIDER, externalId: accountId } },
    create: { userId, provider: ATLASSIAN_PROVIDER, externalId: accountId, email: normalized },
    update: { userId, ...(normalized ? { email: normalized } : {}) },
  });
}
