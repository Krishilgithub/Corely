/**
 * POST /api/sources/[sourceId]/config
 * Saves source settings: who can see the source, the sync scope (Google Drive folderIds/folderNames,
 * GitHub selectedRepos, OneDrive & SharePoint siteIds/siteNames, Google Calendar calendarIds/
 * calendarNames) and whether Corely learns memories from it.
 *
 *   permissions:      "everyone" | "roles" | "private"   ("admins" is the legacy name of "private")
 *   sharedRoleIds:    role ids of this workspace, used when permissions is "roles"
 *   memoryExtraction: "off" stops automatic memory extraction for the source, "on" resumes it (the
 *                     same Source.config key the memory admin API writes, lib/memory/admin.ts)
 *   schedule:         { enabled, intervalMinutes } — scheduled syncs on or off and how often
 *                     (lib/source-schedule.ts). Sync now and change webhooks still work when off.
 *
 * Only the fields sent are changed. A real scope change (different folders or repositories) queues
 * a sync at once (trigger "manual"; it also pulls forward a delayed first sync from connect) and
 * starts it in the background like POST /sync. A visibility-only save leaves the sync state alone.
 * Needs sources:write and the right to manage the source (its owner, or sources:manage).
 * Only the owner may share a personal source such as a mailbox.
 */

import { NextRequest, after } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { canChangeSourceVisibility, getSourceForUser, readerOf, resolveSourceVisibility, sharedRoleIdsOf } from "@/lib/source-access";
import { logAudit } from "@/lib/audit";
import { enqueueSourceSync, isSyncableSourceType, registerBuiltInJobHandlers, runJobById, defaultWorkerId } from "@/lib/jobs";
import { EXTRACTION_CONFIG_KEY, isSourceExtractionOff } from "@/lib/memory/types";
import { publicSourceConfig } from "../../public-config";
import { SYNC_INTERVAL_MINUTES, nextSyncAfterChange } from "@/lib/source-schedule";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// The inline sync run keeps the function alive after the response.
export const maxDuration = 300;

/** Order-insensitive comparison of two string lists (undefined/null = empty = "everything"). */
function sameList(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string"))].sort() : []);
  const x = norm(a);
  const y = norm(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

const configSchema = z.object({
  folderIds: z.array(z.string().max(200)).max(500).nullable().optional(),
  folderNames: z.array(z.string().max(500)).max(500).nullable().optional(),
  selectedRepos: z.array(z.string().max(300)).max(500).optional(),
  // OneDrive & SharePoint: SharePoint site ids (empty = the sites the account follows).
  siteIds: z.array(z.string().min(1).max(400)).max(100).optional(),
  siteNames: z.array(z.string().max(500)).max(100).optional(),
  // Google Calendar: calendar ids (empty = the primary calendar).
  calendarIds: z.array(z.string().min(1).max(400)).max(100).optional(),
  calendarNames: z.array(z.string().max(500)).max(100).optional(),
  memoryExtraction: z.enum(["on", "off"]).optional(),
  permissions: z.enum(["everyone", "roles", "private", "admins"]).optional(),
  sharedRoleIds: z.array(z.string().uuid()).max(50).optional(),
  schedule: z
    .object({
      enabled: z.boolean(),
      intervalMinutes: z.number().int().min(5).max(10080),
    })
    .optional(),
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  try {
    const user = await requirePermission(Permissions.SOURCES_WRITE);
    const { sourceId } = await params;

    const parsed = configSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return errorResponse(parsed.error.issues[0]?.message || "Invalid settings", 400);
    }
    const { folderIds, folderNames, selectedRepos, siteIds, siteNames, calendarIds, calendarNames, memoryExtraction, sharedRoleIds, schedule } = parsed.data;
    const permissions = parsed.data.permissions === "admins" ? "private" : parsed.data.permissions;

    const access = await getSourceForUser(user, sourceId);
    if (!access || (!access.canRead && !access.canManage)) return errorResponse("Source not found", 404);
    if (!access.canManage) return errorResponse("Only the person who connected this source or a source admin can change it", 403);
    const { source } = access;
    if (siteIds !== undefined && source.type !== "microsoft_onedrive") {
      return errorResponse("SharePoint sites can only be chosen for OneDrive & SharePoint sources", 400);
    }
    if (calendarIds !== undefined && source.type !== "google_calendar") {
      return errorResponse("Calendars can only be chosen for Google Calendar sources", 400);
    }

    if (schedule !== undefined && !isSyncableSourceType(source.type)) {
      return errorResponse("This source doesn't sync on a schedule", 400);
    }
    // A listed interval, or the one the source already has (connectors set their own, e.g. Salesforce).
    if (schedule !== undefined && !SYNC_INTERVAL_MINUTES.includes(schedule.intervalMinutes) && schedule.intervalMinutes !== source.syncIntervalMinutes) {
      return errorResponse("Choose one of the listed sync intervals", 400);
    }

    const visibilityChange = permissions !== undefined || sharedRoleIds !== undefined;
    if (visibilityChange && !canChangeSourceVisibility(readerOf(user), source)) {
      return errorResponse("Only the person who connected this source can change who sees it", 403);
    }

    const currentConfig = (source.config as Record<string, unknown>) || {};
    const nextVisibility = permissions ?? resolveSourceVisibility(source);
    const nextRoleIds = Array.from(new Set(sharedRoleIds ?? sharedRoleIdsOf(currentConfig)));
    if (visibilityChange && nextVisibility === "roles") {
      if (nextRoleIds.length === 0) return errorResponse("Pick at least one role to share this source with", 400);
      // Roles must belong to this workspace.
      const found = await prisma.workspaceRole.count({ where: { id: { in: nextRoleIds }, workspaceId: user.workspaceId } });
      if (found !== nextRoleIds.length) return errorResponse("Some of those roles are not in this workspace", 400);
    }

    // Legacy single-folder configs count as a one-item list.
    const currentFolders = Array.isArray(currentConfig.folderIds)
      ? currentConfig.folderIds
      : typeof currentConfig.folderId === "string" && currentConfig.folderId ? [currentConfig.folderId] : [];
    const scopeChanged =
      (folderIds !== undefined && !sameList(folderIds, currentFolders)) ||
      (selectedRepos !== undefined && !sameList(selectedRepos, currentConfig.selectedRepos)) ||
      (siteIds !== undefined && !sameList(siteIds, currentConfig.siteIds)) ||
      (calendarIds !== undefined && !sameList(calendarIds, currentConfig.calendarIds));
    const updatedConfig: Record<string, unknown> = {
      ...currentConfig,
      ...(folderIds !== undefined && { folderIds }),
      ...(folderNames !== undefined && { folderNames }),
      ...(selectedRepos !== undefined && { selectedRepos }),
    };
    // An empty list means the connector's default (followed sites / the primary calendar).
    for (const [ids, names, idKey, nameKey] of [
      [siteIds, siteNames, "siteIds", "siteNames"],
      [calendarIds, calendarNames, "calendarIds", "calendarNames"],
    ] as const) {
      if (ids === undefined) continue;
      if (ids.length === 0) {
        delete updatedConfig[idKey];
        delete updatedConfig[nameKey];
      } else {
        updatedConfig[idKey] = [...new Set(ids)];
        if (names !== undefined) updatedConfig[nameKey] = names.slice(0, ids.length);
      }
    }
    const learningChanged = memoryExtraction !== undefined && (memoryExtraction === "off") !== isSourceExtractionOff(currentConfig);
    if (memoryExtraction === "off") updatedConfig[EXTRACTION_CONFIG_KEY] = "off";
    else if (memoryExtraction === "on") delete updatedConfig[EXTRACTION_CONFIG_KEY];
    if (visibilityChange) {
      updatedConfig.permissions = nextVisibility;
      if (nextVisibility === "roles") updatedConfig.sharedRoleIds = nextRoleIds;
      else delete updatedConfig.sharedRoleIds;
    }

    // An empty folder list means "sync the entire drive". Only touch the folder
    // fields when the caller sent a folder list, so a visibility-only save keeps them.
    if (folderIds !== undefined && (!folderIds || folderIds.length === 0)) {
      delete updatedConfig.folderIds;
      delete updatedConfig.folderNames;
      // also clear legacy fields just in case
      delete updatedConfig.folderId;
      delete updatedConfig.folderName;
    }

    const scheduleChanged =
      schedule !== undefined &&
      (schedule.enabled !== source.scheduleEnabled || schedule.intervalMinutes !== source.syncIntervalMinutes);

    const updatedSource = await prisma.source.update({
      where: { id: source.id },
      data: {
        config: updatedConfig as Prisma.InputJsonObject,
        ...(scheduleChanged && {
          scheduleEnabled: schedule.enabled,
          syncIntervalMinutes: schedule.intervalMinutes,
          nextSyncAt: nextSyncAfterChange(schedule.enabled, schedule.intervalMinutes, source.lastSyncedAt),
        }),
        // A new scope clears the old error; the sync queued below reports its own outcome.
        ...(scopeChanged && { errorMessage: null, ...(source.status === "syncing" ? {} : { status: "idle" }) }),
      },
      select: { id: true, name: true, type: true, status: true, config: true, scheduleEnabled: true, syncIntervalMinutes: true, nextSyncAt: true },
    });

    // Index the new scope now instead of waiting for the schedule. The connectors compare the
    // scope with the one their cursor was taken for and run a full listing when it changed.
    let syncQueued = false;
    if (scopeChanged && isSyncableSourceType(source.type)) {
      const job = await enqueueSourceSync(source, "manual");
      syncQueued = true;
      if (job.status === "queued" && process.env.JOBS_RUN_INLINE !== "false") {
        after(async () => {
          try {
            registerBuiltInJobHandlers();
            await runJobById(job.id, defaultWorkerId("inline"));
          } catch (err) {
            // The job stays queued and the cron/worker picks it up.
            console.error("[Save Config] Inline sync run failed:", err instanceof Error ? err.message : err);
          }
        });
      }
    }

    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: visibilityChange ? "source.share" : "source.update",
      targetType: "source",
      targetId: source.id,
      details: JSON.stringify({
        name: source.name,
        ...(visibilityChange ? { visibility: nextVisibility, roles: nextVisibility === "roles" ? nextRoleIds.length : 0 } : {}),
        ...(scopeChanged ? { scopeChanged: true } : {}),
        ...(learningChanged ? { memoryExtraction } : {}),
        ...(scheduleChanged ? { schedule: schedule.enabled ? schedule.intervalMinutes : "off" } : {}),
      }),
      request,
    });
    if (learningChanged) {
      // Same audit action as the memory admin API, so the memory audit trail is complete.
      await logAudit({
        workspaceId: user.workspaceId,
        userId: user.id,
        action: memoryExtraction === "off" ? "memory.extraction_stop" : "memory.extraction_resume",
        targetType: "source",
        targetId: source.id,
        details: JSON.stringify({ sourceId: source.id, via: "sources" }),
        request,
      });
    }
    return successResponse({
      ...updatedSource,
      config: publicSourceConfig(updatedSource.config),
      visibility: resolveSourceVisibility(updatedSource),
      sharedRoleIds: sharedRoleIdsOf(updatedSource.config),
      syncQueued,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("[Save Config] Error saving configuration:", error);
    return errorResponse("Failed to save configuration", 500);
  }
}
