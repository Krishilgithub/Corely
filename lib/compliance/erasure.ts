/**
 * Erasure (ENT-18, GDPR art. 17).
 *
 * eraseMemberPersonalData: an admin (members:manage) wipes a member's personal data in one workspace:
 *   chats they started (and their messages), memories they wrote by hand, their notifications and
 *   read marks, their sign-in sessions in the workspace, their data exports, their connected-account
 *   identities, and their name/IP/user agent on audit rows (anonymised; the hash chain still verifies,
 *   see lib/audit.ts). The account itself stays (remove the member separately if wanted).
 *
 * deleteAccount: a person deletes their own account, everywhere. Blocked while they are the only
 *   person who can manage members of a workspace that has other members (make someone else an admin
 *   first), or the only member of a workspace (delete the workspace first). Their personal sources
 *   (mailbox, calendar) are deleted; workspace tools they connected (Slack, Notion…) are handed to an
 *   admin so the team keeps its knowledge.
 *
 * What is NOT erased: audit `details` text written about them by others' actions (e.g. "Invited x"),
 * and documents indexed from shared workspace tools that mention them — those belong to the workspace.
 */
import { prisma } from "@/lib/db";
import { anonymiseAuditActor, logAudit } from "@/lib/audit";
import { canManageMembers, listUserWorkspaces, listWorkspaceMembers } from "@/lib/memberships";
import { isPersonalSourceType } from "@/lib/source-visibility";
import { deleteExportBlob } from "./storage";

export interface ErasureSummary {
  chats: number;
  memories: number;
  notifications: number;
  sessions: number;
  exports: number;
  identities: number;
  auditRowsAnonymised: number;
}

/** Memories this person wrote: by authorId, plus legacy hand-written rows matched by name or email. */
function authoredMemoryWhere(workspaceId: string, user: { id: string; name: string | null; email: string }) {
  const names = [user.email, user.name].filter((n): n is string => !!n && n.trim().length > 0);
  return {
    workspaceId,
    OR: [
      // Memories record their author (OrgMemory.authorId): typed in Memory/Projects, saved from Ask or a workflow.
      { authorId: user.id },
      // Legacy hand-written rows from before authorId: the author was stored as their name or email.
      { authorId: null, sourceDocumentId: null, sourceName: { in: names } },
    ],
  };
}

/** Wipe one member's personal data in one workspace. Does not log (callers log with their own action). */
export async function erasePersonalDataInWorkspace(workspaceId: string, userId: string): Promise<ErasureSummary> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true } });
  if (!user) throw new Error("User not found");

  const exports = await prisma.dataExport.findMany({ where: { workspaceId, userId }, select: { id: true, storagePath: true } });
  for (const e of exports) await deleteExportBlob(e.storagePath).catch(() => {});

  const [chats, memories, reads, notifications, sessions, exportRows, identities] = await prisma.$transaction([
    prisma.chatSession.deleteMany({ where: { workspaceId, userId } }),
    prisma.orgMemory.deleteMany({ where: authoredMemoryWhere(workspaceId, user) }),
    prisma.notificationRead.deleteMany({ where: { userId, notification: { workspaceId } } }),
    prisma.notification.deleteMany({ where: { workspaceId, userId } }),
    prisma.session.deleteMany({ where: { workspaceId, userId } }),
    prisma.dataExport.deleteMany({ where: { workspaceId, userId } }),
    prisma.externalIdentity.deleteMany({ where: { userId } }),
    prisma.llmUsage.updateMany({ where: { workspaceId, userId }, data: { userId: null } }),
  ]);
  void reads;
  const auditRowsAnonymised = await anonymiseAuditActor(workspaceId, userId);
  return {
    chats: chats.count,
    memories: memories.count,
    notifications: notifications.count,
    sessions: sessions.count,
    exports: exportRows.count,
    identities: identities.count,
    auditRowsAnonymised,
  };
}

export class ErasureError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "ErasureError";
  }
}

/** Admin erases a member's personal data in their workspace. */
export async function eraseMemberPersonalData(input: {
  workspaceId: string;
  targetUserId: string;
  actorUserId: string;
  request?: Request | null;
}): Promise<ErasureSummary> {
  const members = await listWorkspaceMembers(input.workspaceId);
  if (!members.some((m) => m.userId === input.targetUserId)) throw new ErasureError("Member not found", 404);
  const summary = await erasePersonalDataInWorkspace(input.workspaceId, input.targetUserId);
  await logAudit({
    workspaceId: input.workspaceId,
    userId: input.actorUserId === input.targetUserId ? null : input.actorUserId,
    action: "member.erase",
    targetType: "user",
    targetId: input.targetUserId,
    details: JSON.stringify(summary),
    request: input.request,
  });
  return summary;
}

export interface AccountDeletionBlocker {
  workspaceId: string;
  workspaceName: string;
  reason: "sole_admin" | "sole_member";
  message: string;
}

/** Why this person cannot delete their account yet (empty = they can). */
export async function accountDeletionBlockers(userId: string): Promise<AccountDeletionBlocker[]> {
  const workspaces = await listUserWorkspaces(userId);
  const blockers: AccountDeletionBlocker[] = [];
  for (const ws of workspaces) {
    const full = await prisma.workspace.findUnique({ where: { id: ws.id }, select: { deletionRequestedAt: true } });
    const members = (await listWorkspaceMembers(ws.id)).filter((m) => m.status === "active");
    const others = members.filter((m) => m.userId !== userId);
    const me = members.find((m) => m.userId === userId);
    if (others.length === 0) {
      // A workspace already scheduled for deletion will be purged anyway.
      if (!full?.deletionRequestedAt) {
        blockers.push({
          workspaceId: ws.id,
          workspaceName: ws.name,
          reason: "sole_member",
          message: `You're the only member of "${ws.name}". Delete the workspace first (Settings → Data & privacy).`,
        });
      }
      continue;
    }
    if (me && canManageMembers(me) && !others.some((m) => canManageMembers(m))) {
      blockers.push({
        workspaceId: ws.id,
        workspaceName: ws.name,
        reason: "sole_admin",
        message: `You're the only admin of "${ws.name}". Make someone else an admin first.`,
      });
    }
  }
  return blockers;
}

/**
 * Delete the signed-in person's account. Throws ErasureError (409) with the blockers' messages when
 * the sole-owner guard applies. Returns the workspaces it touched.
 */
export async function deleteAccount(input: { userId: string; request?: Request | null }): Promise<{ workspaces: string[] }> {
  const blockers = await accountDeletionBlockers(input.userId);
  if (blockers.length > 0) throw new ErasureError(blockers.map((b) => b.message).join(" "), 409);

  const workspaces = await listUserWorkspaces(input.userId);
  const ids = [...new Set([...workspaces.map((w) => w.id)])];
  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { workspaceId: true } });
  if (!user) throw new ErasureError("User not found", 404);
  if (!ids.includes(user.workspaceId)) ids.push(user.workspaceId);

  for (const workspaceId of ids) {
    const members = (await listWorkspaceMembers(workspaceId)).filter((m) => m.status === "active" && m.userId !== input.userId);
    const heir = members.find((m) => canManageMembers(m)) ?? members[0] ?? null;

    // Sources: personal ones go; workspace tools are handed to an admin (sources.user_id is required).
    const sources = await prisma.source.findMany({ where: { workspaceId, userId: input.userId }, select: { id: true, type: true, name: true } });
    for (const s of sources) {
      if (isPersonalSourceType(s.type) || !heir) {
        await prisma.$transaction([
          prisma.orgMemory.deleteMany({ where: { workspaceId, sourceDocument: { sourceId: s.id } } }),
          prisma.source.delete({ where: { id: s.id } }),
        ]);
      } else {
        await prisma.source.update({ where: { id: s.id }, data: { userId: heir.userId } });
      }
    }

    const summary = await erasePersonalDataInWorkspace(workspaceId, input.userId);
    await logAudit({
      workspaceId,
      userId: null,
      action: "account.delete",
      targetType: "user",
      targetId: input.userId,
      details: JSON.stringify({ ...summary, sourcesRemoved: sources.filter((s) => isPersonalSourceType(s.type) || !heir).length, sourcesReassigned: heir ? sources.filter((s) => !isPersonalSourceType(s.type)).length : 0 }),
      request: input.request,
    });
  }

  // Sources in workspaces the user is no longer a member of (left earlier) also block the delete.
  const leftover = await prisma.source.findMany({ where: { userId: input.userId }, select: { id: true, workspaceId: true } });
  for (const s of leftover) {
    await prisma.$transaction([
      prisma.orgMemory.deleteMany({ where: { workspaceId: s.workspaceId, sourceDocument: { sourceId: s.id } } }),
      prisma.source.delete({ where: { id: s.id } }),
    ]);
  }
  await anonymiseAuditActor(null, input.userId);
  await prisma.user.delete({ where: { id: input.userId } });
  return { workspaces: ids };
}
