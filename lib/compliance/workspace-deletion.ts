/**
 * Workspace deletion (ENT-18). An admin (settings:manage) requests it by typing the workspace name;
 * Noviant then waits a 30-day grace period during which any admin can cancel. The `workspace.purge`
 * job runs at the scheduled time and deletes everything: sources, documents, chunks and vectors,
 * chats, memories, audit log, exports (and their files in Supabase Storage), then the workspace row
 * (every other table cascades from it). Members whose only workspace it was are deleted with it;
 * members of other workspaces keep their account and move to another workspace.
 *
 * While deletion is pending the public API is off (lib/api-auth.ts) and every member sees a banner
 * in Settings → Data & privacy.
 */
import { prisma } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { logAudit } from "@/lib/audit";
import { createNotification } from "@/lib/notifications";
import { escapeHtml, renderLayout, sendEmail } from "@/lib/email";
import { canManageMembers, listWorkspaceMembers, rehomeUser } from "@/lib/memberships";
import { deleteWorkspaceExportBlobs } from "./storage";

export const WORKSPACE_PURGE_JOB = "workspace.purge";
export const DELETION_GRACE_DAYS = 30;

export const purgeDedupeKey = (workspaceId: string) => `${WORKSPACE_PURGE_JOB}:${workspaceId}`;

export class WorkspaceDeletionError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "WorkspaceDeletionError";
  }
}

export async function requestWorkspaceDeletion(input: {
  workspaceId: string;
  userId: string;
  confirmName: string;
  request?: Request | null;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const ws = await prisma.workspace.findUnique({ where: { id: input.workspaceId }, select: { id: true, name: true, deletionRequestedAt: true } });
  if (!ws) throw new WorkspaceDeletionError("Workspace not found", 404);
  if (ws.deletionRequestedAt) throw new WorkspaceDeletionError("Deletion is already scheduled for this workspace.", 409);
  if (input.confirmName.trim() !== ws.name.trim()) {
    throw new WorkspaceDeletionError("Type the workspace name exactly to confirm.", 400);
  }
  const scheduledFor = new Date(now.getTime() + DELETION_GRACE_DAYS * 86_400_000);
  await prisma.workspace.update({
    where: { id: ws.id },
    data: { deletionRequestedAt: now, deletionScheduledFor: scheduledFor },
  });
  // workspaceId stays null on the job: the purge deletes the workspace, which would cascade to the job row.
  await enqueue(WORKSPACE_PURGE_JOB, { workspaceId: ws.id }, { runAt: scheduledFor, dedupeKey: purgeDedupeKey(ws.id), maxAttempts: 10 });
  await logAudit({
    workspaceId: ws.id,
    userId: input.userId,
    action: "workspace.delete_request",
    targetType: "workspace",
    targetId: ws.id,
    details: JSON.stringify({ scheduledFor: scheduledFor.toISOString() }),
    request: input.request,
  });
  await createNotification({
    workspaceId: ws.id,
    title: "Workspace scheduled for deletion",
    message: `"${ws.name}" and all its data will be deleted on ${scheduledFor.toISOString().slice(0, 10)}. An admin can cancel this in Settings → Data & privacy.`,
    iconType: "AlertTriangle",
    link: "/dashboard/settings/data",
  });
  return { deletionRequestedAt: now, deletionScheduledFor: scheduledFor };
}

export async function cancelWorkspaceDeletion(input: { workspaceId: string; userId: string; request?: Request | null }) {
  const ws = await prisma.workspace.findUnique({ where: { id: input.workspaceId }, select: { id: true, name: true, deletionRequestedAt: true } });
  if (!ws) throw new WorkspaceDeletionError("Workspace not found", 404);
  if (!ws.deletionRequestedAt) throw new WorkspaceDeletionError("No deletion is scheduled.", 409);
  await prisma.workspace.update({ where: { id: ws.id }, data: { deletionRequestedAt: null, deletionScheduledFor: null } });
  // The job also re-checks the workspace when it runs, so a job that is already running stops safely.
  await prisma.job.deleteMany({ where: { dedupeKey: purgeDedupeKey(ws.id), status: "queued" } });
  await logAudit({
    workspaceId: ws.id,
    userId: input.userId,
    action: "workspace.delete_cancel",
    targetType: "workspace",
    targetId: ws.id,
    details: JSON.stringify({}),
    request: input.request,
  });
  await createNotification({
    workspaceId: ws.id,
    title: "Workspace deletion cancelled",
    message: `"${ws.name}" will not be deleted.`,
    iconType: "CheckCircle2",
    link: "/dashboard/settings/data",
  });
}

const BATCH = 5000;

async function deleteInBatches(sql: () => Promise<number>): Promise<number> {
  let total = 0;
  for (;;) {
    const n = await sql();
    total += n;
    if (n < BATCH) return total;
  }
}

export interface PurgeResult {
  purged: boolean;
  reason?: string;
  chunks?: number;
  documents?: number;
  usersDeleted?: number;
  usersKept?: number;
}

/**
 * Delete a workspace whose grace period is over. Idempotent and resumable: re-running after a
 * timeout continues where it stopped. Skips when deletion was cancelled or is not due yet.
 */
export async function purgeWorkspace(workspaceId: string, now = new Date()): Promise<PurgeResult> {
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { id: true, name: true, deletionScheduledFor: true },
  });
  if (!ws) return { purged: false, reason: "already_deleted" };
  if (!ws.deletionScheduledFor) return { purged: false, reason: "cancelled" };
  if (ws.deletionScheduledFor > now) return { purged: false, reason: "not_due" };

  // Who to tell afterwards (admins), and who to keep (members of other workspaces).
  const members = await listWorkspaceMembers(workspaceId);
  const adminEmails = members.filter((m) => m.status === "active" && canManageMembers(m)).map((m) => m.email);

  // Files in storage first (rows hold their paths).
  const exports = await prisma.dataExport.findMany({ where: { workspaceId }, select: { storagePath: true } });
  await deleteWorkspaceExportBlobs(workspaceId, exports.map((e) => e.storagePath));

  // The big tables in batches so one statement never runs for minutes.
  const chunks = await deleteInBatches(() =>
    prisma.$executeRaw`DELETE FROM document_chunks WHERE id IN (SELECT id FROM document_chunks WHERE workspace_id = ${workspaceId}::uuid LIMIT ${BATCH})`
  );
  const documents = await deleteInBatches(() =>
    prisma.$executeRaw`DELETE FROM documents WHERE id IN (SELECT id FROM documents WHERE workspace_id = ${workspaceId}::uuid LIMIT ${BATCH})`
  );
  // sources.user_id is RESTRICT: delete sources before any user.
  await prisma.source.deleteMany({ where: { workspaceId } });

  // Users whose home is this workspace: keep (and re-home) those with another active membership.
  const homeUsers = await prisma.user.findMany({ where: { workspaceId }, select: { id: true } });
  let usersKept = 0;
  for (const u of homeUsers) {
    await prisma.membership.deleteMany({ where: { userId: u.id, workspaceId } });
    if (await rehomeUser(u.id)) usersKept++;
  }
  const remaining = await prisma.user.findMany({ where: { workspaceId }, select: { id: true } });
  // Any source they own elsewhere would block the delete; such users are kept above, so this is a guard.
  await prisma.source.deleteMany({ where: { userId: { in: remaining.map((u) => u.id) } } });

  await prisma.workspace.delete({ where: { id: workspaceId } }); // cascades users, chats, audit log, roles, jobs…

  if (adminEmails.length) {
    const html = renderLayout(
      "Workspace deleted",
      `<p>The Noviant workspace <strong>${escapeHtml(ws.name)}</strong> and all its data have been permanently deleted, as requested ${DELETION_GRACE_DAYS} days ago.</p>`
    );
    for (const to of adminEmails) {
      await sendEmail({ to, subject: `Noviant workspace "${ws.name}" deleted`, html }).catch(() => null);
    }
  }
  console.info("[compliance] workspace purged", { workspaceId, chunks, documents, usersDeleted: remaining.length, usersKept });
  return { purged: true, chunks, documents, usersDeleted: remaining.length, usersKept };
}
