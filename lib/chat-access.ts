import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { hasAnyPermission, Permissions } from "./rbac";

/**
 * Who may see and change an Ask Noviant conversation (ENT-05).
 *
 * - A conversation belongs to the person who started it (ChatSession.userId).
 * - visibility "workspace": everyone in the workspace may read it, export it and rate answers.
 * - Only the owner renames, deletes, shares/unshares it or keeps asking in it.
 * - Conversations from before ownership existed (userId null) are visible, and can be renamed
 *   or deleted, only by workspace admins (members:manage or teams:manage). Nobody can share them.
 */

export type ChatUser = {
  id: string;
  workspaceId: string;
  workspaceRole?: { permissions: unknown } | null;
};

export const CHAT_VISIBILITIES = ["private", "workspace"] as const;
export type ChatVisibility = (typeof CHAT_VISIBILITIES)[number];

/** Workspace admins: the only people who see conversations that have no owner. */
export function canSeeOwnerlessChats(user: ChatUser): boolean {
  return hasAnyPermission(user.workspaceRole?.permissions, [Permissions.MEMBERS_MANAGE, Permissions.TEAMS_MANAGE]);
}

/** Conversations the user may read. */
export function chatReadWhere(user: ChatUser): Prisma.ChatSessionWhereInput {
  const or: Prisma.ChatSessionWhereInput[] = [{ userId: user.id }, { visibility: "workspace", userId: { not: null } }];
  if (canSeeOwnerlessChats(user)) or.push({ userId: null });
  return { workspaceId: user.workspaceId, OR: or };
}

/** Conversations the user may change (rename, delete, continue). */
export function chatWriteWhere(user: ChatUser): Prisma.ChatSessionWhereInput {
  const or: Prisma.ChatSessionWhereInput[] = [{ userId: user.id }];
  if (canSeeOwnerlessChats(user)) or.push({ userId: null });
  return { workspaceId: user.workspaceId, OR: or };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One conversation the user may read, or null (also for ids that are not UUIDs). */
export async function findReadableChat(user: ChatUser, sessionId: string) {
  if (!UUID_RE.test(sessionId)) return null;
  return prisma.chatSession.findFirst({ where: { AND: [{ id: sessionId }, chatReadWhere(user)] } });
}

/**
 * One conversation the user may change, or null. /api/ask uses this before it appends a
 * question to an existing conversation.
 */
export async function findWritableChat(user: ChatUser, sessionId: string) {
  if (!UUID_RE.test(sessionId)) return null;
  return prisma.chatSession.findFirst({ where: { AND: [{ id: sessionId }, chatWriteWhere(user)] } });
}

/** What the caller may do with a conversation they can read, for the UI. */
export function chatPermissionsFor(user: ChatUser, session: { userId: string | null }) {
  const isOwner = session.userId === user.id;
  const canManage = isOwner || (session.userId === null && canSeeOwnerlessChats(user));
  return { isOwner, canManage, canShare: isOwner };
}
