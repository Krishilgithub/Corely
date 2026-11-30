/**
 * GET /api/sources/[sourceId]/folders
 * Fetches the list of folders from the connected Google Drive source to let the user select a specific folder.
 * It only ever returns real Drive folders. When Drive cannot be reached it returns an error, never sample data.
 *
 * Lists every page (up to MAX_FOLDERS) across My Drive, "shared with me" and Shared Drives
 * (corpora=allDrives with supportsAllDrives/includeItemsFromAllDrives), and adds each Shared Drive
 * itself so a whole Shared Drive can be chosen (the connector walks it like a folder).
 * Response: { folders: [{ id, name, parents, driveId, kind: "folder" | "shared_drive" }], truncated }
 */

import { NextRequest } from "next/server";
import { google, type drive_v3 } from "googleapis";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getSourceForUser } from "@/lib/source-access";
import { authorizedGoogleClient, GoogleReconnectError } from "@/modules/sources/connectors/google-auth";

export const dynamic = "force-dynamic";

/** Folders listed at most (the picker is a flat, searchable list). */
const MAX_FOLDERS = 5000;
const FOLDER_MIME = "application/vnd.google-apps.folder";

interface FolderRow {
  id: string;
  name: string;
  parents: string[];
  driveId: string | null;
  kind: "folder" | "shared_drive";
}

async function listSharedDrives(drive: drive_v3.Drive): Promise<FolderRow[]> {
  const rows: FolderRow[] = [];
  let pageToken: string | undefined;
  do {
    const res = await drive.drives.list({ pageSize: 100, pageToken, fields: "nextPageToken, drives(id, name)" });
    for (const d of res.data.drives ?? []) {
      if (d.id) rows.push({ id: d.id, name: `${d.name ?? "Untitled"} (Shared drive)`, parents: [], driveId: d.id, kind: "shared_drive" });
    }
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken && rows.length < MAX_FOLDERS);
  return rows;
}

async function listFolders(drive: drive_v3.Drive): Promise<{ folders: FolderRow[]; truncated: boolean }> {
  const folders: FolderRow[] = [];
  let pageToken: string | undefined;
  do {
    const res = await drive.files.list({
      corpora: "allDrives",
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
      pageSize: 1000,
      pageToken,
      q: `mimeType = '${FOLDER_MIME}' and trashed = false`,
      fields: "nextPageToken, files(id, name, parents, driveId)",
      orderBy: "name",
    });
    for (const f of res.data.files ?? []) {
      if (f.id) folders.push({ id: f.id, name: f.name ?? "Untitled folder", parents: f.parents ?? [], driveId: f.driveId ?? null, kind: "folder" });
    }
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken && folders.length < MAX_FOLDERS);
  return { folders: folders.slice(0, MAX_FOLDERS), truncated: Boolean(pageToken) || folders.length > MAX_FOLDERS };
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  let user;
  try {
    // Listing folders reads the owner's Drive, and is only used to change the sync scope.
    user = await requirePermission(Permissions.SOURCES_WRITE);
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("[Get Folders] Auth error:", error);
    return errorResponse("Internal Server Error", 500);
  }

  const { sourceId } = await params;

  // The source must belong to the caller's workspace and be one they may manage.
  const access = await getSourceForUser(user, sourceId);
  if (!access || (!access.canRead && !access.canManage)) {
    return errorResponse("Source not found", 404);
  }
  if (!access.canManage) {
    return errorResponse("Only the person who connected this source or a source admin can change its folders", 403);
  }
  const source = access.source;

  if (source.type !== "google_drive") {
    return errorResponse("Folder selection is only supported for Google Drive sources", 400);
  }

  // Without a refresh token we cannot read Drive. The user must connect again.
  if (!source.refreshToken) {
    return errorResponse("Reconnect Google Drive to load your folders", 409);
  }

  try {
    // Same client and credentials as the Drive connector; refreshed tokens are saved back.
    const auth = await authorizedGoogleClient(source, "Google Drive");
    const driveClient = google.drive({ version: "v3", auth });

    const [sharedDrives, listed] = await Promise.all([
      // An account without Shared Drives (or a personal Gmail account) answers with an empty list.
      listSharedDrives(driveClient),
      listFolders(driveClient),
    ]);

    // An empty list is a real answer: this Drive has no folders.
    return successResponse({ folders: [...sharedDrives, ...listed.folders], truncated: listed.truncated });
  } catch (err) {
    if (err instanceof GoogleReconnectError) return errorResponse("Reconnect Google Drive to load your folders", 409);
    // Log the reason only: Google's error objects carry the request (and its auth header).
    console.error("[Get Folders] Failed to fetch Google Drive folders:", err instanceof Error ? err.message : "error");
    return errorResponse("Could not load folders from Google Drive. Try again, or reconnect Google Drive.", 502);
  }
}
