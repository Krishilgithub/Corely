/**
 * OneDrive / SharePoint sharing → Corely document access (CON-02).
 *
 * Graph lists an item's effective permissions (own and inherited) at
 * GET /drives/{drive-id}/items/{item-id}/permissions. Each one maps to principals:
 *
 *   link scope "anonymous" (anyone with the link)        → mode "public" (anyone who can see the source)
 *   link scope "organization" (people in the org)         → domain of the connected account
 *   link scope "users" / "existingAccess", direct grants  → the identities in grantedToV2 / grantedToIdentitiesV2
 *     user      { id, email }                            → external_user microsoft:<Entra object id> + email
 *     siteUser  { email, loginName }                     → email (from `email`, else the claims login name);
 *                                                          the SharePoint "Everyone except external users" /
 *                                                          "Everyone" claims → domain of the connected account
 *     group     { id }                                   → its members when MICROSOFT_EXPAND_GROUPS=true and
 *                                                          GroupMember.Read.All is granted; else external_group
 *     siteGroup { id, loginName } (SharePoint group)     → external_group (Graph v1 cannot list its members)
 *   invitation.email                                      → email
 *
 * external_group principals match nobody today (Corely has no group-membership store), so a file shared
 * only through a SharePoint group is visible to the connecting user alone: never wider than the tool.
 */
import type { AccessPrincipal, DocumentAccessInput } from "@/modules/sources/pipeline";
import { normalizeEmail } from "@/lib/document-access";
import { GraphError, MICROSOFT_PROVIDER, type GraphClient } from "./microsoft-graph";

interface GraphIdentity {
  id?: string | null;
  email?: string | null;
  displayName?: string | null;
  loginName?: string | null;
}

export interface GraphIdentitySet {
  user?: GraphIdentity | null;
  siteUser?: GraphIdentity | null;
  group?: GraphIdentity | null;
  siteGroup?: GraphIdentity | null;
  application?: GraphIdentity | null;
}

export interface GraphPermission {
  id?: string;
  roles?: string[];
  link?: { scope?: string | null; type?: string | null } | null;
  grantedToV2?: GraphIdentitySet | null;
  grantedToIdentitiesV2?: GraphIdentitySet[] | null;
  /** Deprecated shapes some tenants still return. */
  grantedTo?: GraphIdentitySet | null;
  grantedToIdentities?: GraphIdentitySet[] | null;
  invitation?: { email?: string | null } | null;
}

export interface AclContext {
  /** The connected account (always allowed: they can open the file). */
  ownerEmail: string | null;
  ownerId: string | null;
}

export interface MappedAccess {
  access: DocumentAccessInput;
  /** Entra group ids that could be expanded into members. */
  groupIds: string[];
}

function emailDomain(email: string | null): string | null {
  const at = email?.lastIndexOf("@") ?? -1;
  return email && at > 0 ? email.slice(at + 1) : null;
}

/** SharePoint claims login names: "i:0#.f|membership|ana@contoso.com" → "ana@contoso.com". */
export function emailFromLoginName(loginName: string | null | undefined): string | null {
  if (!loginName) return null;
  const last = loginName.split("|").pop() ?? "";
  return normalizeEmail(last);
}

/** SharePoint's org-wide claims: "Everyone except external users" and "Everyone". */
export function isEveryoneClaim(loginName: string | null | undefined): boolean {
  if (!loginName) return false;
  return /spo-grid-all-users|^c:0\(\.s\|true$|^c:0-\.f\|rolemanager\|spo-grid-all-users/i.test(loginName);
}

export function permissionsToAccess(permissions: GraphPermission[], ctx: AclContext): MappedAccess {
  const principals = new Map<string, AccessPrincipal>();
  const groupIds = new Set<string>();
  const add = (p: AccessPrincipal) => principals.set(`${p.type}\u0000${p.provider ?? ""}\u0000${p.id}`, p);
  const addEmail = (value: string | null | undefined) => {
    const e = normalizeEmail(value);
    if (e) add({ type: "email", id: e });
  };
  const orgDomain = emailDomain(normalizeEmail(ctx.ownerEmail));
  const addOrg = () => {
    if (orgDomain) add({ type: "domain", id: orgDomain });
  };

  const addIdentitySet = (set: GraphIdentitySet | null | undefined) => {
    if (!set) return;
    if (set.user) {
      if (set.user.id) add({ type: "external_user", id: set.user.id, provider: MICROSOFT_PROVIDER });
      addEmail(set.user.email);
    }
    if (set.siteUser) {
      if (isEveryoneClaim(set.siteUser.loginName)) addOrg();
      else {
        addEmail(set.siteUser.email);
        if (!normalizeEmail(set.siteUser.email)) addEmail(emailFromLoginName(set.siteUser.loginName));
      }
    }
    if (set.group?.id) {
      groupIds.add(set.group.id);
      add({ type: "external_group", id: set.group.id, provider: MICROSOFT_PROVIDER });
    }
    if (set.siteGroup) {
      if (isEveryoneClaim(set.siteGroup.loginName)) addOrg();
      else {
        const id = set.siteGroup.loginName || set.siteGroup.id;
        if (id) add({ type: "external_group", id: `sharepoint:${id}`, provider: MICROSOFT_PROVIDER });
      }
    }
  };

  for (const perm of permissions) {
    const scope = perm.link?.scope?.toLowerCase();
    if (scope === "anonymous") return { access: { mode: "public" }, groupIds: [] };
    if (scope === "organization") addOrg();
    addIdentitySet(perm.grantedToV2 ?? perm.grantedTo);
    for (const s of perm.grantedToIdentitiesV2 ?? perm.grantedToIdentities ?? []) addIdentitySet(s);
    addEmail(perm.invitation?.email);
  }

  if (ctx.ownerId) add({ type: "external_user", id: ctx.ownerId, provider: MICROSOFT_PROVIDER });
  addEmail(ctx.ownerEmail);
  return { access: { mode: "restricted", principals: [...principals.values()] }, groupIds: [...groupIds] };
}

/** Members of Entra groups, cached per run. A group we may not read stays an external_group. */
export class GroupExpander {
  private readonly cache = new Map<string, AccessPrincipal[] | null>();
  private denied = false;
  constructor(private readonly client: GraphClient, private readonly maxMembers = 5000) {}

  /** Whether expansion was refused (no GroupMember.Read.All): reported once per run. */
  get wasDenied(): boolean {
    return this.denied;
  }

  async members(groupId: string): Promise<AccessPrincipal[] | null> {
    if (this.cache.has(groupId)) return this.cache.get(groupId)!;
    if (this.denied) return null;
    let result: AccessPrincipal[] | null = null;
    try {
      const users = await this.client.collect<{ id?: string; mail?: string | null; userPrincipalName?: string | null }>(
        `/groups/${encodeURIComponent(groupId)}/transitiveMembers/microsoft.graph.user?$select=id,mail,userPrincipalName&$top=999`,
        { max: this.maxMembers }
      );
      result = [];
      for (const u of users) {
        if (u.id) result.push({ type: "external_user", id: u.id, provider: MICROSOFT_PROVIDER });
        const e = normalizeEmail(u.mail);
        if (e) result.push({ type: "email", id: e });
      }
    } catch (err) {
      if (err instanceof GraphError && (err.status === 403 || err.status === 401)) this.denied = true;
      else if (!(err instanceof GraphError && err.status === 404)) throw err;
    }
    this.cache.set(groupId, result);
    return result;
  }

  /** Add the members of every expandable group to a restricted access list (the group principal stays). */
  async expand(mapped: MappedAccess): Promise<DocumentAccessInput> {
    if (mapped.access.mode !== "restricted" || mapped.groupIds.length === 0) return mapped.access;
    const principals = [...(mapped.access.principals ?? [])];
    for (const id of mapped.groupIds) {
      const members = await this.members(id);
      if (members) principals.push(...members);
    }
    return { mode: "restricted", principals };
  }
}
