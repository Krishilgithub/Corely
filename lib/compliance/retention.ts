/**
 * Data retention (ENT-18). Admins set, per workspace, how long Noviant keeps:
 *   chatHistoryDays                   conversations (by last activity); null = keep forever
 *   auditLogDays                      audit entries; null = keep forever, otherwise at least 90 days
 *   disconnectedSourceDocumentsDays   indexed documents of sources that stopped syncing (status "error")
 *                                     with no successful sync for this long; null = keep
 * Stored in workspace.settings.retention and enforced nightly by the `retention.sweep` job
 * (lib/jobs/register/compliance.ts), which also expires data exports after 7 days.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { logAudit, purgeAuditLogsBefore } from "@/lib/audit";
import { deleteExportBlob } from "./storage";

export interface RetentionSettings {
  chatHistoryDays: number | null;
  auditLogDays: number | null;
  disconnectedSourceDocumentsDays: number | null;
}

export const RETENTION_LIMITS = {
  chatHistoryDays: { min: 7, max: 3650 },
  auditLogDays: { min: 90, max: 3650 },
  disconnectedSourceDocumentsDays: { min: 1, max: 3650 },
} as const;

export const DEFAULT_RETENTION: RetentionSettings = {
  chatHistoryDays: null,
  auditLogDays: null,
  disconnectedSourceDocumentsDays: null,
};

const days = (key: keyof typeof RETENTION_LIMITS, label: string) =>
  z
    .union([
      z
        .number()
        .int()
        .min(RETENTION_LIMITS[key].min, `${label} must be at least ${RETENTION_LIMITS[key].min} days`)
        .max(RETENTION_LIMITS[key].max, `${label} can be at most ${RETENTION_LIMITS[key].max} days`),
      z.null(),
    ]);

export const retentionSchema = z.object({
  chatHistoryDays: days("chatHistoryDays", "Chat history"),
  auditLogDays: days("auditLogDays", "Audit log retention"),
  disconnectedSourceDocumentsDays: days("disconnectedSourceDocumentsDays", "Disconnected source retention"),
});

function clampDays(value: unknown, key: keyof typeof RETENTION_LIMITS): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const { min, max } = RETENTION_LIMITS[key];
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/** The retention settings stored on a workspace, with bad values clamped into range. */
export function readRetention(settings: unknown): RetentionSettings {
  const r = (settings as { retention?: Record<string, unknown> } | null)?.retention ?? {};
  return {
    chatHistoryDays: clampDays(r.chatHistoryDays, "chatHistoryDays"),
    auditLogDays: clampDays(r.auditLogDays, "auditLogDays"),
    disconnectedSourceDocumentsDays: clampDays(r.disconnectedSourceDocumentsDays, "disconnectedSourceDocumentsDays"),
  };
}

/** Save retention without touching other keys of workspace.settings (other tabs write there too). */
export async function saveRetention(workspaceId: string, retention: RetentionSettings): Promise<void> {
  await prisma.$executeRaw`
    UPDATE workspaces
    SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{retention}', ${JSON.stringify(retention)}::jsonb, true),
        updated_at = now()
    WHERE id = ${workspaceId}::uuid`;
}

export const EXPORT_TTL_DAYS = 7;

export interface WorkspaceSweepResult {
  workspaceId: string;
  chatsDeleted: number;
  auditRowsDeleted: number;
  documentsDeleted: number;
  sourcesCleared: number;
}

const DAY_MS = 86_400_000;

/** Statuses that mean a source is no longer connected and syncing. */
export const DISCONNECTED_SOURCE_STATUSES = ["error", "disconnected"];

/** Apply one workspace's retention settings. Safe to run repeatedly. */
export async function sweepWorkspaceRetention(
  workspace: { id: string; settings: unknown },
  now = new Date()
): Promise<WorkspaceSweepResult> {
  const r = readRetention(workspace.settings);
  const result: WorkspaceSweepResult = { workspaceId: workspace.id, chatsDeleted: 0, auditRowsDeleted: 0, documentsDeleted: 0, sourcesCleared: 0 };

  if (r.chatHistoryDays) {
    const cutoff = new Date(now.getTime() - r.chatHistoryDays * DAY_MS);
    const { count } = await prisma.chatSession.deleteMany({ where: { workspaceId: workspace.id, updatedAt: { lt: cutoff } } });
    result.chatsDeleted = count;
  }

  if (r.disconnectedSourceDocumentsDays) {
    const cutoff = new Date(now.getTime() - r.disconnectedSourceDocumentsDays * DAY_MS);
    const stale = await prisma.source.findMany({
      where: {
        workspaceId: workspace.id,
        status: { in: DISCONNECTED_SOURCE_STATUSES },
        type: { not: "manual_upload" },
        OR: [{ lastSyncedAt: { lt: cutoff } }, { lastSyncedAt: null, updatedAt: { lt: cutoff } }],
        documents: { some: {} },
      },
      select: { id: true, name: true },
    });
    for (const source of stale) {
      const [, docs] = await prisma.$transaction([
        prisma.orgMemory.deleteMany({ where: { workspaceId: workspace.id, sourceDocument: { sourceId: source.id } } }),
        prisma.document.deleteMany({ where: { sourceId: source.id } }),
        // Next sync (after reconnecting) must be a full one.
        prisma.source.update({ where: { id: source.id }, data: { itemsIndexed: 0, syncCursor: {} } }),
      ]);
      result.documentsDeleted += docs.count;
      result.sourcesCleared++;
      await logAudit({
        workspaceId: workspace.id,
        action: "retention.source_documents_purge",
        targetType: "source",
        targetId: source.id,
        details: JSON.stringify({ name: source.name, documents: docs.count, days: r.disconnectedSourceDocumentsDays }),
      });
    }
  }

  if (result.chatsDeleted > 0) {
    await logAudit({
      workspaceId: workspace.id,
      action: "retention.chat_purge",
      targetType: "chat",
      details: JSON.stringify({ chats: result.chatsDeleted, days: r.chatHistoryDays }),
    });
  }

  if (r.auditLogDays) {
    result.auditRowsDeleted = await purgeAuditLogsBefore(workspace.id, new Date(now.getTime() - r.auditLogDays * DAY_MS));
  }

  return result;
}

/** Expire ready exports past their expiry and delete their files. */
export async function expireExports(now = new Date()): Promise<number> {
  const due = await prisma.dataExport.findMany({
    where: { status: { in: ["ready", "failed", "queued", "running"] }, expiresAt: { lt: now } },
    select: { id: true, storagePath: true, workspaceId: true },
    take: 500,
  });
  for (const exp of due) {
    await deleteExportBlob(exp.storagePath).catch(() => {});
    await prisma.dataExport.update({ where: { id: exp.id }, data: { status: "expired", storagePath: null, sizeBytes: null } });
  }
  return due.length;
}

export interface RetentionSweepResult {
  workspaces: WorkspaceSweepResult[];
  exportsExpired: number;
}

/** Nightly sweep: every workspace with a retention setting, then expired exports. */
export async function runRetentionSweep(now = new Date(), onlyWorkspaceId?: string): Promise<RetentionSweepResult> {
  const workspaces = await prisma.workspace.findMany({
    where: onlyWorkspaceId ? { id: onlyWorkspaceId } : {},
    select: { id: true, settings: true },
  });
  const results: WorkspaceSweepResult[] = [];
  for (const ws of workspaces) {
    const r = readRetention(ws.settings);
    if (!r.chatHistoryDays && !r.auditLogDays && !r.disconnectedSourceDocumentsDays) continue;
    try {
      results.push(await sweepWorkspaceRetention(ws, now));
    } catch (err) {
      console.error("[retention] sweep failed for a workspace:", err instanceof Error ? err.message : "error");
    }
  }
  const exportsExpired = await expireExports(now);
  return { workspaces: results, exportsExpired };
}
