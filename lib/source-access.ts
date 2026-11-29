import { prisma } from "./db";
import {
  canManageSource,
  canReadSource,
  type SourceReader,
} from "./source-visibility";

export {
  canManageSource,
  canReadSource,
  canChangeSourceVisibility,
  resolveSourceVisibility,
  sharedRoleIdsOf,
  isPersonalSourceType,
} from "./source-visibility";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The user fields the source rules need. `auth()` and `requirePermission()` return a
 * user that fits. `role` (the legacy users.role string) is accepted but ignored:
 * permissions come only from the workspace role (ENT-27).
 */
export type AccessUser = {
  id: string;
  workspaceId: string;
  roleId?: string | null;
  role?: string;
  workspaceRole?: { permissions: unknown } | null;
};

export function readerOf(user: AccessUser): SourceReader {
  return { id: user.id, roleId: user.roleId ?? null, permissions: user.workspaceRole?.permissions ?? [] };
}

/**
 * The sources whose content a user may read: their own, the ones shared with everyone,
 * the ones shared with their role, and every source only when their role holds the
 * opt-in `sources:read_all` (see lib/source-visibility.ts for the rule).
 *
 * Every route that returns documents, chunks, citations or memories drawn from documents
 * filters by this list. /api/ask and /api/search use it too.
 */
export async function getVisibleSourceIds(user: AccessUser): Promise<string[]> {
  const reader = readerOf(user);
  const sources = await prisma.source.findMany({
    where: { workspaceId: user.workspaceId },
    select: { id: true, userId: true, type: true, config: true },
  });
  return sources.filter((s) => canReadSource(reader, s)).map((s) => s.id);
}

/**
 * Loads one source of the caller's workspace with what the caller may do with it.
 * Returns null when the source does not exist in the workspace.
 */
export async function getSourceForUser(user: AccessUser, sourceId: string) {
  if (!UUID_RE.test(sourceId)) return null;
  const source = await prisma.source.findFirst({ where: { id: sourceId, workspaceId: user.workspaceId } });
  if (!source) return null;
  const reader = readerOf(user);
  return { source, canRead: canReadSource(reader, source), canManage: canManageSource(reader, source) };
}
