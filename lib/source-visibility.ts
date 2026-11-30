/**
 * Who may read a source's content. Pure functions with no database access, so the
 * browser (Sources page) and the server (lib/source-access.ts) share one rule.
 *
 * A source's visibility is stored in `Source.config.permissions`:
 *   "everyone" every member of the workspace
 *   "roles"    members whose workspace role is listed in `config.sharedRoleIds`
 *   "private"  only the person who connected it
 * Legacy value "admins" (the old "Restricted" option) means "private".
 * When nothing is stored, personal sources (a mailbox, a calendar, a WhatsApp business number) are
 * private and workspace tools (Slack, Notion, Drive, GitHub, Linear, uploads…) are shared with everyone,
 * which is how they behaved before visibility existed.
 *
 * On top of that, the opt-in permission `sources:read_all` reads everything. No default
 * role has it (CON-01): admins must add it to a role on purpose.
 */

export type SourceVisibility = "everyone" | "roles" | "private";

export const SOURCE_VISIBILITIES: readonly SourceVisibility[] = ["everyone", "roles", "private"];

/** Source types that hold one person's own data. Private unless the owner shares them. */
export const PERSONAL_SOURCE_TYPES: readonly string[] = [
  "gmail",
  "google_calendar",
  // Microsoft 365 (Wave 3b): a mailbox and a calendar.
  "microsoft_outlook",
  "microsoft_calendar",
  // WhatsApp Business: customer chats on one person's business number.
  "whatsapp",
  // Legacy names kept so old rows stay private.
  "outlook",
  "outlook_mail",
  "outlook_calendar",
];

/** The permission that bypasses source visibility. Kept as a string so this file stays client-safe. */
export const READ_ALL_SOURCES_PERMISSION = "sources:read_all";

export function isPersonalSourceType(type: string): boolean {
  return PERSONAL_SOURCE_TYPES.includes(type);
}

function configObject(config: unknown): Record<string, unknown> {
  return config && typeof config === "object" && !Array.isArray(config) ? (config as Record<string, unknown>) : {};
}

/** The visibility a source really has, with legacy and unset values resolved. */
export function resolveSourceVisibility(source: { type: string; config: unknown }): SourceVisibility {
  const raw = configObject(source.config).permissions;
  if (raw === "everyone" || raw === "roles" || raw === "private") return raw;
  if (raw === "admins") return "private";
  return isPersonalSourceType(source.type) ? "private" : "everyone";
}

/** Role ids a "roles" source is shared with. */
export function sharedRoleIdsOf(config: unknown): string[] {
  const ids = configObject(config).sharedRoleIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

export interface SourceReader {
  id: string;
  roleId?: string | null;
  /** WorkspaceRole.permissions (a JSON array of strings). */
  permissions: unknown;
}

export interface VisibilitySource {
  userId: string;
  type: string;
  config: unknown;
}

function holds(permissions: unknown, permission: string): boolean {
  return Array.isArray(permissions) && permissions.includes(permission);
}

/** True when this person may read the source's content (documents, chunks, citations). */
export function canReadSource(reader: SourceReader, source: VisibilitySource): boolean {
  if (source.userId === reader.id) return true;
  if (holds(reader.permissions, READ_ALL_SOURCES_PERMISSION)) return true;
  const visibility = resolveSourceVisibility(source);
  if (visibility === "everyone") return true;
  if (visibility === "roles") return !!reader.roleId && sharedRoleIdsOf(source.config).includes(reader.roleId);
  return false;
}

/**
 * True when this person may administer the source: delete it, change its scope, add or
 * delete documents. Owners need sources:write; anyone else needs sources:manage. The
 * shared "Manual Uploads" bucket belongs to every writer.
 */
export function canManageSource(reader: SourceReader, source: VisibilitySource): boolean {
  if (holds(reader.permissions, "sources:manage")) return true;
  if (!holds(reader.permissions, "sources:write")) return false;
  return source.userId === reader.id || source.type === "manual_upload";
}

/**
 * True when this person may change who can see the source. Only the owner may share a
 * personal source (a mailbox); a workspace tool can also be re-shared by sources:manage.
 */
export function canChangeSourceVisibility(reader: SourceReader, source: VisibilitySource): boolean {
  if (source.userId === reader.id) return holds(reader.permissions, "sources:write") || holds(reader.permissions, "sources:manage");
  if (isPersonalSourceType(source.type)) return false;
  return holds(reader.permissions, "sources:manage");
}
