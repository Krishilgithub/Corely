/**
 * Google Drive connector (CON-02, CON-05, CON-06, CON-08, CON-13, CON-16).
 *
 * Runs inside the `source.sync` job (lib/jobs/source-sync.ts owns the SyncRun) and writes only
 * through the ingestion pipeline.
 *
 * Full sync (first run, folder scope changed, or weekly reconciliation):
 *   1. changes.getStartPageToken first, so edits made while we list are picked up next time.
 *   2. List everything in scope: My Drive + "shared with me" (corpora=user) and every Shared Drive
 *      (corpora=drive), or, with chosen folders, a paginated walk of those folders and subfolders.
 *   3. Index each supported file, then purgeUnseen (only when the listing was complete).
 * Incremental sync: changes.list from Source.syncCursor.pageToken. Removed/trashed/out-of-scope
 * files are deleted with deleteDocuments; changed files are re-indexed. Files whose content did not
 * change (same modifiedTime) reuse the stored text, so permission-only changes cost no download.
 *
 * Formats: Google Docs (text), Sheets (exported as .xlsx so every tab is read), Slides (text),
 * PDF, .docx, .xlsx, .pptx, plain text, Markdown and CSV (modules/sources/parsers).
 * Access (CON-02): each file's permissions become the document's access list (see driveAccess).
 * Push (CON-05): a changes.watch channel per source (id + random token in syncCursor.driveChannel),
 * renewed by the google.drive_watch_renew job; /api/webhooks/drive verifies it and queues a sync.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { google, type drive_v3 } from "googleapis";
import type { Source } from "@prisma/client";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { enqueue, RescheduleJobError } from "@/lib/jobs/queue";
import type { ConnectorSync, ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { readDriveChannel, type DriveChannel } from "@/lib/webhooks/verify";
import { scopeMetadata } from "@/lib/document-scope";
import { errorStatus } from "@/lib/retry";
import {
  deleteDocuments,
  purgeUnseen,
  upsertDocument,
  type AccessPrincipal,
  type DocumentAccessInput,
} from "@/modules/sources/pipeline";
import {
  checkFileSize,
  cleanText,
  extractText,
  fileKind,
  FileTooLargeError,
  maxFileBytes,
  MIME,
  UnsupportedFileError,
  type FileKind,
} from "@/modules/sources/parsers";
import {
  authorizedGoogleClient,
  googleCall,
  googleErrorReason,
  GoogleReconnectError,
  mapPool,
  mergeSyncCursor,
  shortError,
} from "./google-auth";
import { DRIVE_WATCH_RENEW_JOB, driveWatchRenewDedupeKey, type DriveWatchRenewPayload } from "./google-jobs";

const PRODUCT = "Google Drive" as const;
const FOLDER_MIME = "application/vnd.google-apps.folder";

/** Re-list everything this often even when the change feed works (drift, folder moves, lost events). */
export const FULL_RESYNC_MS = 7 * 24 * 3600_000;
/** Files processed at once (each one downloads, parses and embeds). */
const CONCURRENCY = 3;
/** Failed file ids remembered for the next incremental run. */
const MAX_RETRY_IDS = 500;
/** Requested lifetime of a push channel. Google caps changes.watch channels at one week. */
const CHANNEL_TTL_MS = 7 * 24 * 3600_000;
/** Renew a channel this long before it expires. */
export const CHANNEL_RENEW_BEFORE_MS = 24 * 3600_000;

/** Google-native formats and what we export them as. */
const GOOGLE_EXPORTS: Record<string, { exportMime: string; fileType: string; parse: "text" | "xlsx" }> = {
  "application/vnd.google-apps.document": { exportMime: "text/plain", fileType: "google_doc", parse: "text" },
  // CSV export only returns the first tab; .xlsx keeps every sheet.
  "application/vnd.google-apps.spreadsheet": { exportMime: MIME.xlsx, fileType: "google_sheet", parse: "xlsx" },
  "application/vnd.google-apps.presentation": { exportMime: "text/plain", fileType: "google_slides", parse: "text" },
};

/** Uploaded file types we download and parse. */
const BINARY_MIME_TYPES = [
  MIME.pdf,
  MIME.docx,
  MIME.xlsx,
  MIME.pptx,
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "text/csv",
  "text/tab-separated-values",
];

export const SUPPORTED_DRIVE_MIME_TYPES = [...Object.keys(GOOGLE_EXPORTS), ...BINARY_MIME_TYPES];

const FILE_FIELDS =
  "id,name,mimeType,modifiedTime,webViewLink,size,parents,trashed,driveId," +
  "owners(emailAddress),permissions(id,type,role,emailAddress,domain,allowFileDiscovery,deleted)";

type DriveClient = drive_v3.Drive;
type DriveFile = drive_v3.Schema$File;
type DrivePermission = drive_v3.Schema$Permission;

// ── Format and access mapping (pure, unit-tested) ─────────────────────────────

export interface DriveFormat {
  fileType: string;
  /** Google-native: export with this MIME type. */
  exportMime?: string;
  parse: "text" | "xlsx" | FileKind;
}

export function driveFormat(file: Pick<DriveFile, "mimeType" | "name">): DriveFormat | null {
  const mime = file.mimeType ?? "";
  const native = GOOGLE_EXPORTS[mime];
  if (native) return { fileType: native.fileType, exportMime: native.exportMime, parse: native.parse };
  if (mime.startsWith("application/vnd.google-apps.")) return null; // folders, forms, drawings, shortcuts…
  const kind = fileKind({ mimeType: mime, fileName: file.name });
  if (!kind) return null;
  const isMarkdown = /markdown/.test(mime) || /\.(md|markdown)$/i.test(file.name ?? "");
  const fileType = kind === "text" ? (isMarkdown ? "markdown" : "txt") : kind;
  return { fileType, parse: kind };
}

/**
 * Who can open a Drive file, as a document access list (CON-02):
 *  - "anyone" (public on the web, or anyone with the link) → public;
 *  - otherwise restricted to the users (email), Google Groups (external_group) and whole domains
 *    (domain) on the file, plus its owners and the account that connected Drive.
 * When the permissions could not be read (the connected account cannot see the sharing settings),
 * only the owners and the connected account get access: never wider than we can prove.
 */
export function driveAccess(input: {
  permissions: DrivePermission[] | null | undefined;
  ownerEmails?: Array<string | null | undefined>;
  connectedEmail?: string | null;
}): DocumentAccessInput {
  const principals = new Map<string, AccessPrincipal>();
  const add = (p: AccessPrincipal) => principals.set(`${p.type}:${p.id}`, p);
  const addEmail = (email: string | null | undefined) => {
    const e = email?.trim().toLowerCase();
    if (e) add({ type: "email", id: e });
  };

  for (const permission of input.permissions ?? []) {
    if (permission.deleted) continue;
    switch (permission.type) {
      case "anyone":
        return { mode: "public" };
      case "user":
        addEmail(permission.emailAddress);
        break;
      case "group":
        if (permission.emailAddress) add({ type: "external_group", provider: "google", id: permission.emailAddress.trim().toLowerCase() });
        break;
      case "domain":
        if (permission.domain) add({ type: "domain", id: permission.domain.trim().toLowerCase() });
        break;
    }
  }
  for (const owner of input.ownerEmails ?? []) addEmail(owner);
  addEmail(input.connectedEmail);
  return { mode: "restricted", principals: [...principals.values()] };
}

// ── Cursor ────────────────────────────────────────────────────────────────────

export interface DriveCursor {
  /** changes.list page token for the next incremental run. */
  pageToken?: string;
  /** Folder scope the token was taken for; a different scope forces a full sync. */
  scopeKey?: string;
  fullSyncedAt?: string;
  /** File ids that failed last time and are retried on the next incremental run. */
  retry?: string[];
  driveChannel?: DriveChannel;
  /** Why push notifications are not active, when creating the channel failed. */
  channelError?: string | null;
}

function readCursor(raw: unknown): DriveCursor {
  return raw && typeof raw === "object" ? (raw as DriveCursor) : {};
}

interface FolderRoot {
  id: string;
  name: string;
}

/** Chosen folders from Source.config (folderIds/folderNames, or the legacy folderId/folderName). */
export function folderRootsOf(config: Record<string, unknown>): FolderRoot[] {
  const ids: string[] = Array.isArray(config.folderIds)
    ? config.folderIds.filter((x): x is string => typeof x === "string" && x.length > 0)
    : typeof config.folderId === "string" && config.folderId
      ? [config.folderId]
      : [];
  const names = config.folderNames ?? (typeof config.folderName === "string" ? [config.folderName] : undefined);
  return ids.map((id, i) => {
    const name = Array.isArray(names)
      ? String(names[i] ?? "")
      : names && typeof names === "object"
        ? String((names as Record<string, unknown>)[id] ?? "")
        : "";
    return { id, name: name || "Drive folder" };
  });
}

export function scopeKeyOf(roots: FolderRoot[]): string {
  return roots.length ? roots.map(r => r.id).sort().join(",") : "all";
}

// ── Run state ─────────────────────────────────────────────────────────────────

interface DriveRun {
  drive: DriveClient;
  sourceId: string;
  runId: string;
  connectedEmail: string | null;
  roots: Map<string, FolderRoot>;
  skipped: Map<string, number>;
  failedIds: Set<string>;
  failures: number;
  toDelete: Set<string>;
}

function escapeQuery(id: string): string {
  return id.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function noteSkip(run: DriveRun, reason: string) {
  run.skipped.set(reason, (run.skipped.get(reason) ?? 0) + 1);
}

function summary(run: DriveRun): ConnectorSyncResult {
  const parts: string[] = [];
  if (run.failures) parts.push(`${run.failures} file${run.failures === 1 ? "" : "s"} could not be downloaded and will be retried`);
  const skips = [...run.skipped.entries()].map(([reason, n]) => `${n} ${reason}`);
  if (skips.length) parts.push(`skipped ${skips.join(", ")}`);
  if (!parts.length) return {};
  return { status: run.failures ? "partial" : undefined, error: `${parts.join("; ")}.` };
}

// ── Per-file indexing ─────────────────────────────────────────────────────────

class SkipFile extends Error {}

async function listPermissions(run: DriveRun, fileId: string): Promise<DrivePermission[] | null> {
  const all: DrivePermission[] = [];
  let pageToken: string | undefined;
  try {
    do {
      const res = await googleCall(PRODUCT, () =>
        run.drive.permissions.list({
          fileId,
          supportsAllDrives: true,
          pageSize: 100,
          pageToken,
          fields: "nextPageToken,permissions(id,type,role,emailAddress,domain,allowFileDiscovery,deleted)",
        })
      );
      all.push(...(res.data.permissions ?? []));
      pageToken = res.data.nextPageToken ?? undefined;
    } while (pageToken);
    return all;
  } catch (err) {
    if (err instanceof GoogleReconnectError) throw err;
    // 403/404: the connected account can't see the sharing settings. Fall back to owners only.
    return null;
  }
}

async function fileAccess(run: DriveRun, file: DriveFile): Promise<DocumentAccessInput> {
  const permissions = file.permissions ?? (await listPermissions(run, file.id!));
  return driveAccess({
    permissions,
    ownerEmails: (file.owners ?? []).map(o => o.emailAddress),
    connectedEmail: run.connectedEmail,
  });
}

function asBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return Buffer.from(String(data ?? ""), "utf8");
}

async function downloadText(run: DriveRun, file: DriveFile, format: DriveFormat): Promise<string> {
  const fileId = file.id!;
  let data: Buffer;
  if (format.exportMime) {
    try {
      const res = await googleCall(PRODUCT, () =>
        run.drive.files.export({ fileId, mimeType: format.exportMime! }, { responseType: "arraybuffer" })
      );
      data = asBuffer(res.data);
    } catch (err) {
      if (googleErrorReason(err) === "exportSizeLimitExceeded") throw new SkipFile("too large for Google to export (over 10 MB)");
      throw err;
    }
  } else {
    checkFileSize(file.size, maxFileBytes());
    const res = await googleCall(PRODUCT, () =>
      run.drive.files.get({ fileId, alt: "media", supportsAllDrives: true }, { responseType: "arraybuffer" })
    );
    data = asBuffer(res.data);
  }

  try {
    if (format.parse === "text") return cleanText(data.toString("utf8").replace(/^﻿/, ""));
    const mimeType = format.parse === "xlsx" && format.exportMime ? MIME.xlsx : file.mimeType;
    return await extractText({ data, mimeType, fileName: file.name });
  } catch (err) {
    if (err instanceof FileTooLargeError || err instanceof UnsupportedFileError) throw err;
    // Corrupt or password-protected files: retrying won't help.
    throw new SkipFile("could not be read (damaged or password-protected)");
  }
}

function sameInstant(a: Date | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a.getTime() === new Date(b).getTime();
}

type FileOutcome = "indexed" | "skipped" | "failed";

/**
 * Index one file. Returns "skipped" (with a reason noted) for files we deliberately don't index:
 * the caller removes any stale copy of those in incremental runs; full runs purge them.
 */
async function indexFile(run: DriveRun, file: DriveFile, rootIds: string[]): Promise<FileOutcome> {
  const fileId = file.id!;
  const format = driveFormat(file);
  if (!format) return "skipped"; // unsupported types are not worth a note

  const existing = await prisma.document.findUnique({
    where: { sourceId_externalId: { sourceId: run.sourceId, externalId: fileId } },
    select: { rawContent: true, sourceUpdatedAt: true, indexStatus: true },
  });

  try {
    const access = await fileAccess(run, file);
    const unchanged =
      existing?.indexStatus === "indexed" && !!existing.rawContent && sameInstant(existing.sourceUpdatedAt, file.modifiedTime);
    const content = unchanged ? existing!.rawContent! : await downloadText(run, file, format);
    if (!content.trim()) throw new SkipFile("had no readable text");

    const scopes = new Map<string, { type: "folder"; id: string; name?: string }>();
    for (const rootId of rootIds) {
      const root = run.roots.get(rootId);
      if (root) scopes.set(root.id, { type: "folder", id: root.id, name: root.name });
    }
    for (const parent of file.parents ?? []) if (!scopes.has(parent)) scopes.set(parent, { type: "folder", id: parent });

    const name = file.name || "Untitled";
    await upsertDocument({
      runId: run.runId,
      sourceId: run.sourceId,
      externalId: fileId,
      title: name,
      url: file.webViewLink ?? null,
      fileType: format.fileType,
      content,
      sourceUpdatedAt: file.modifiedTime ? new Date(file.modifiedTime) : null,
      access,
      metadata: {
        ...scopeMetadata("google_drive", [...scopes.values()]),
        source_type: "google_drive",
        document_title: name,
        file_type: format.fileType,
        url: file.webViewLink ?? null,
        mime_type: file.mimeType ?? null,
        drive_id: file.driveId ?? null,
        modified_time: file.modifiedTime ?? null,
      },
    });
    return "indexed";
  } catch (err) {
    if (err instanceof GoogleReconnectError) throw err;
    if (err instanceof SkipFile) {
      noteSkip(run, err.message);
      return "skipped";
    }
    if (err instanceof FileTooLargeError) {
      noteSkip(run, `larger than the ${Math.round(err.limit / (1024 * 1024))} MB limit`);
      return "skipped";
    }
    if (err instanceof UnsupportedFileError) return "skipped";

    // Download/API failure: retry next time, and keep the previous copy searchable meanwhile
    // (re-upserting the stored text marks it seen, so a full run's purge keeps it).
    console.warn(`[Google Drive] File ${fileId} failed: ${shortError(err)}`);
    run.failures++;
    run.failedIds.add(fileId);
    if (existing?.rawContent) {
      await upsertDocument({
        runId: run.runId,
        sourceId: run.sourceId,
        externalId: fileId,
        title: file.name || "Untitled",
        url: file.webViewLink ?? null,
        fileType: format.fileType,
        content: existing.rawContent,
        sourceUpdatedAt: existing.sourceUpdatedAt,
      }).catch(() => undefined);
    }
    return "failed";
  }
}

// ── Listing ───────────────────────────────────────────────────────────────────

const mimeFilter = () => SUPPORTED_DRIVE_MIME_TYPES.map(t => `mimeType = '${t}'`).join(" or ");

/** Page through files.list, handing each page to `onPage`. Returns false if Google said the result is incomplete. */
async function listFiles(
  run: DriveRun,
  params: drive_v3.Params$Resource$Files$List,
  onPage: (files: DriveFile[]) => Promise<void>
): Promise<boolean> {
  let complete = true;
  let pageToken: string | undefined;
  do {
    const res = await googleCall(PRODUCT, () =>
      run.drive.files.list({
        ...params,
        pageSize: 1000,
        pageToken,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
        fields: `nextPageToken,incompleteSearch,files(${FILE_FIELDS})`,
      })
    );
    if (res.data.incompleteSearch) complete = false;
    await onPage((res.data.files ?? []).filter(f => !!f.id));
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken);
  return complete;
}

async function listSharedDrives(run: DriveRun): Promise<drive_v3.Schema$Drive[]> {
  const drives: drive_v3.Schema$Drive[] = [];
  let pageToken: string | undefined;
  do {
    const res = await googleCall(PRODUCT, () =>
      run.drive.drives.list({ pageSize: 100, pageToken, fields: "nextPageToken,drives(id,name)" })
    );
    drives.push(...(res.data.drives ?? []));
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken);
  return drives.filter(d => !!d.id);
}

async function processPage(run: DriveRun, files: DriveFile[], seen: Set<string>, rootIdsOf: (f: DriveFile) => string[]) {
  const fresh = files.filter(f => f.mimeType !== FOLDER_MIME && !f.trashed && !seen.has(f.id!));
  fresh.forEach(f => seen.add(f.id!));
  await mapPool(fresh, CONCURRENCY, f => indexFile(run, f, rootIdsOf(f)));
}

/** Everything the account can open: My Drive + shared with me, then each Shared Drive. */
async function listEverything(run: DriveRun, seen: Set<string>): Promise<boolean> {
  const q = `trashed = false and (${mimeFilter()})`;
  let complete = await listFiles(run, { q, corpora: "user" }, files => processPage(run, files, seen, () => []));
  for (const sharedDrive of await listSharedDrives(run)) {
    const ok = await listFiles(run, { q, corpora: "drive", driveId: sharedDrive.id! }, files =>
      processPage(run, files, seen, () => [])
    );
    complete = complete && ok;
  }
  return complete;
}

/** Breadth-first walk of the chosen folders (every page of every folder), indexing as it goes. */
async function walkFolders(run: DriveRun, seen: Set<string>): Promise<boolean> {
  let complete = true;
  const visited = new Set<string>();
  for (const root of run.roots.values()) {
    const queue = [root.id];
    while (queue.length) {
      const folderId = queue.shift()!;
      if (visited.has(folderId)) continue;
      visited.add(folderId);
      const ok = await listFiles(
        run,
        { q: `'${escapeQuery(folderId)}' in parents and trashed = false`, corpora: "allDrives" },
        async files => {
          for (const f of files) if (f.mimeType === FOLDER_MIME && !visited.has(f.id!)) queue.push(f.id!);
          await processPage(run, files, seen, () => [root.id]);
        }
      );
      complete = complete && ok;
    }
  }
  return complete;
}

// ── Full and incremental runs ─────────────────────────────────────────────────

async function startPageToken(run: DriveRun): Promise<string> {
  const res = await googleCall(PRODUCT, () => run.drive.changes.getStartPageToken({ supportsAllDrives: true }));
  if (!res.data.startPageToken) throw new Error("Google Drive returned no start page token");
  return res.data.startPageToken;
}

async function fullSync(run: DriveRun, scopeKey: string): Promise<ConnectorSyncResult> {
  const token = await startPageToken(run);
  const seen = new Set<string>();
  const complete = run.roots.size ? await walkFolders(run, seen) : await listEverything(run, seen);

  if (complete) await purgeUnseen({ runId: run.runId, sourceId: run.sourceId });
  else console.warn(`[Google Drive] Source ${run.sourceId}: Google returned an incomplete listing; nothing was purged.`);

  await mergeSyncCursor(run.sourceId, {
    pageToken: token,
    scopeKey,
    fullSyncedAt: complete ? new Date().toISOString() : undefined,
    retry: [...run.failedIds].slice(0, MAX_RETRY_IDS),
  });
  return summary(run);
}

class NeedsFullSync extends Error {}

/** Which chosen folder a file sits under (walking parents up), or null. Memoised per run. */
function makeRootResolver(run: DriveRun) {
  const memo = new Map<string, string | null>();
  const resolve = async (folderId: string, depth: number): Promise<string | null> => {
    if (run.roots.has(folderId)) return folderId;
    if (memo.has(folderId)) return memo.get(folderId)!;
    if (depth > 40) return null;
    let parents: string[] = [];
    try {
      const res = await googleCall(PRODUCT, () =>
        run.drive.files.get({ fileId: folderId, supportsAllDrives: true, fields: "id,parents" })
      );
      parents = res.data.parents ?? [];
    } catch (err) {
      if (err instanceof GoogleReconnectError) throw err;
      parents = [];
    }
    let found: string | null = null;
    for (const p of parents) {
      found = await resolve(p, depth + 1);
      if (found) break;
    }
    memo.set(folderId, found);
    return found;
  };
  return async (file: DriveFile): Promise<string | null> => {
    for (const p of file.parents ?? []) {
      const root = await resolve(p, 0);
      if (root) return root;
    }
    return null;
  };
}

async function fetchFile(run: DriveRun, fileId: string): Promise<DriveFile | null> {
  try {
    const res = await googleCall(PRODUCT, () =>
      run.drive.files.get({ fileId, supportsAllDrives: true, fields: FILE_FIELDS })
    );
    return res.data;
  } catch (err) {
    if (err instanceof GoogleReconnectError) throw err;
    if (errorStatus(err) === 404) return null;
    throw err;
  }
}

async function incrementalSync(run: DriveRun, cursor: DriveCursor): Promise<ConnectorSyncResult> {
  const changed = new Map<string, DriveFile | null>(); // null: removed / no longer visible
  let pageToken: string | undefined = cursor.pageToken;
  let newStartPageToken: string | undefined;
  const scoped = run.roots.size > 0;

  try {
    do {
      const res = await googleCall(PRODUCT, () =>
        run.drive.changes.list({
          pageToken: pageToken!,
          pageSize: 1000,
          spaces: "drive",
          includeRemoved: true,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
          fields: `nextPageToken,newStartPageToken,changes(changeType,removed,fileId,driveId,file(${FILE_FIELDS}))`,
        })
      );
      for (const change of res.data.changes ?? []) {
        if (change.changeType === "drive") {
          // Lost access to a whole Shared Drive: its files don't each get a change entry.
          if (change.removed) throw new NeedsFullSync();
          continue;
        }
        if (!change.fileId) continue;
        const file = change.removed ? null : change.file ?? null;
        if (file?.mimeType === FOLDER_MIME) {
          // A folder moved, trashed or unshared changes what is in scope for every file below it.
          if (scoped || file.trashed) throw new NeedsFullSync();
          continue;
        }
        if (change.removed && scoped && run.roots.has(change.fileId)) throw new NeedsFullSync();
        changed.set(change.fileId, file);
      }
      pageToken = res.data.nextPageToken ?? undefined;
      newStartPageToken = res.data.newStartPageToken ?? newStartPageToken;
    } while (pageToken);
  } catch (err) {
    if (err instanceof NeedsFullSync) throw err;
    // An invalid or expired page token: start over with a full listing.
    if (errorStatus(err) === 400 || errorStatus(err) === 404) throw new NeedsFullSync();
    throw err;
  }

  // Retry files that failed last time, and documents whose embedding failed (CON-07).
  const failedDocs = await prisma.document.findMany({
    where: { sourceId: run.sourceId, indexStatus: "failed" },
    select: { externalId: true },
    take: MAX_RETRY_IDS,
  });
  for (const id of [...(cursor.retry ?? []), ...failedDocs.map(d => d.externalId)]) {
    if (changed.has(id)) continue;
    changed.set(id, await fetchFile(run, id));
  }

  const rootOf = scoped ? makeRootResolver(run) : null;
  const entries = [...changed.entries()];
  await mapPool(entries, CONCURRENCY, async ([fileId, file]) => {
    if (!file || file.trashed) {
      run.toDelete.add(fileId);
      return;
    }
    let rootIds: string[] = [];
    if (rootOf) {
      const root = await rootOf(file);
      if (!root) {
        run.toDelete.add(fileId); // moved out of the chosen folders
        return;
      }
      rootIds = [root];
    }
    const outcome = await indexFile(run, file, rootIds);
    if (outcome === "skipped") run.toDelete.add(fileId);
  });

  if (run.toDelete.size) await deleteDocuments({ runId: run.runId, sourceId: run.sourceId, externalIds: [...run.toDelete] });
  await mergeSyncCursor(run.sourceId, {
    pageToken: newStartPageToken ?? cursor.pageToken,
    retry: [...run.failedIds].slice(0, MAX_RETRY_IDS),
  });
  return summary(run);
}

// ── Push notifications (changes.watch) ────────────────────────────────────────

/** Push needs a public HTTPS address on a domain verified in Google Cloud. Off with GOOGLE_DRIVE_PUSH=false. */
export function drivePushEnabled(): boolean {
  if (process.env.GOOGLE_DRIVE_PUSH === "false") return false;
  const url = appUrl("/api/webhooks/drive");
  return url.startsWith("https://") && !/\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(url);
}

function channelExpiry(channel: DriveChannel | null): number {
  const n = Number(channel?.expiration);
  return Number.isFinite(n) ? n : 0;
}

/** Create a new changes.watch channel (stopping the old one) and store it in syncCursor.driveChannel. */
export async function renewDriveWatch(drive: DriveClient, sourceId: string, old: DriveChannel | null): Promise<DriveChannel> {
  const pageToken = (await googleCall(PRODUCT, () => drive.changes.getStartPageToken({ supportsAllDrives: true }))).data.startPageToken;
  if (!pageToken) throw new Error("Google Drive returned no start page token");
  const id = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const res = await googleCall(PRODUCT, () =>
    drive.changes.watch({
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
      requestBody: {
        id,
        type: "web_hook",
        address: appUrl("/api/webhooks/drive"),
        token,
        expiration: String(Date.now() + CHANNEL_TTL_MS),
      },
    })
  );
  const channel: DriveChannel = {
    id,
    token,
    resourceId: res.data.resourceId ?? undefined,
    expiration: Number(res.data.expiration) || Date.now() + CHANNEL_TTL_MS,
  };
  await mergeSyncCursor(sourceId, { driveChannel: channel, channelError: null });

  if (old?.id && old.resourceId) {
    await drive.channels.stop({ requestBody: { id: old.id, resourceId: old.resourceId } }).catch(() => undefined);
  }
  return channel;
}

async function scheduleRenewal(source: Pick<Source, "id" | "workspaceId">, channel: DriveChannel) {
  const runAt = new Date(Math.max(Date.now() + 60_000, channelExpiry(channel) - CHANNEL_RENEW_BEFORE_MS));
  await enqueue(DRIVE_WATCH_RENEW_JOB, { sourceId: source.id } satisfies DriveWatchRenewPayload, {
    dedupeKey: driveWatchRenewDedupeKey(source.id),
    workspaceId: source.workspaceId,
    runAt,
    maxAttempts: 5,
  });
}

/** Make sure the source has a live channel (create or renew it) and a renewal job queued. Never throws. */
async function ensureDriveWatch(drive: DriveClient, source: Pick<Source, "id" | "workspaceId">): Promise<void> {
  if (!drivePushEnabled()) return;
  try {
    const current = await prisma.source.findUnique({ where: { id: source.id }, select: { syncCursor: true } });
    let channel = readDriveChannel(current?.syncCursor);
    if (!channel || channelExpiry(channel) - Date.now() < CHANNEL_RENEW_BEFORE_MS) {
      channel = await renewDriveWatch(drive, source.id, channel);
    }
    await scheduleRenewal(source, channel);
  } catch (err) {
    if (err instanceof GoogleReconnectError) return;
    // Usually: the domain isn't verified for push in Google Cloud. Syncs still run on schedule.
    const message = shortError(err);
    console.warn(`[Google Drive] Push notifications unavailable for source ${source.id}: ${message}`);
    await mergeSyncCursor(source.id, { channelError: message }).catch(() => undefined);
  }
}

/**
 * Stop the source's push channel, for when the source is disconnected (otherwise Google keeps
 * calling /api/webhooks/drive until the channel expires, up to a week). Call it before the source
 * row (and its tokens) is deleted. Best effort: never throws; says what happened for the log.
 */
export async function stopDriveWatch(
  source: Pick<Source, "id" | "accessToken" | "refreshToken" | "syncCursor">
): Promise<"stopped" | "no_channel" | "failed"> {
  const channel = readDriveChannel(source.syncCursor);
  if (!channel?.id || !channel.resourceId) return "no_channel";
  try {
    const auth = await authorizedGoogleClient(source, PRODUCT);
    await googleCall(PRODUCT, () =>
      google.drive({ version: "v3", auth }).channels.stop({ requestBody: { id: channel.id, resourceId: channel.resourceId } })
    );
    return "stopped";
  } catch (err) {
    // 404: the channel already expired. A revoked grant can't stop it; it expires on its own.
    if (errorStatus(err) === 404) return "no_channel";
    console.warn(`[Google Drive] Could not stop the push channel of source ${source.id}: ${shortError(err)}`);
    return "failed";
  }
}

/**
 * Job handler: renew the source's channel when it is within a day of expiring, then reschedule
 * itself for the next renewal. Ends (no reschedule) when the source is gone or push is off.
 */
export async function handleDriveWatchRenew(payload: DriveWatchRenewPayload): Promise<void> {
  if (!payload?.sourceId || !drivePushEnabled()) return;
  const source = await prisma.source.findUnique({ where: { id: payload.sourceId } });
  if (!source || source.type !== "google_drive") return;

  let channel = readDriveChannel(source.syncCursor);
  if (!channel || channelExpiry(channel) - Date.now() < CHANNEL_RENEW_BEFORE_MS) {
    try {
      const auth = await authorizedGoogleClient(source, PRODUCT);
      channel = await renewDriveWatch(google.drive({ version: "v3", auth }), source.id, channel);
    } catch (err) {
      // The next successful sync re-creates the channel and this job.
      if (err instanceof GoogleReconnectError) return;
      throw err;
    }
  }
  const delay = Math.max(60_000, channelExpiry(channel) - CHANNEL_RENEW_BEFORE_MS - Date.now());
  throw new RescheduleJobError(delay, "Next Drive push channel renewal");
}

// ── Entry point ───────────────────────────────────────────────────────────────

export const syncGoogleDrive: ConnectorSync = async (sourceId: string, ctx: ConnectorSyncContext) => {
  const source = await prisma.source.findUnique({ where: { id: sourceId } });
  if (!source) throw new Error(`Source ${sourceId} not found`);

  const auth = await authorizedGoogleClient(source, PRODUCT);
  const drive = google.drive({ version: "v3", auth });
  const config = (source.config && typeof source.config === "object" ? source.config : {}) as Record<string, unknown>;

  let connectedEmail = typeof config.email === "string" && config.email ? config.email.toLowerCase() : null;
  if (!connectedEmail) {
    const about = await googleCall(PRODUCT, () => drive.about.get({ fields: "user(emailAddress)" }));
    connectedEmail = about.data.user?.emailAddress?.toLowerCase() ?? null;
  }

  const roots = folderRootsOf(config);
  const scopeKey = scopeKeyOf(roots);
  const newRun = (): DriveRun => ({
    drive,
    sourceId,
    runId: ctx.runId,
    connectedEmail,
    roots: new Map(roots.map(r => [r.id, r])),
    skipped: new Map(),
    failedIds: new Set(),
    failures: 0,
    toDelete: new Set(),
  });

  const cursor = readCursor(source.syncCursor);
  const fullSyncedAt = cursor.fullSyncedAt ? Date.parse(cursor.fullSyncedAt) : NaN;
  const fullDue =
    !cursor.pageToken || cursor.scopeKey !== scopeKey || !Number.isFinite(fullSyncedAt) || Date.now() - fullSyncedAt > FULL_RESYNC_MS;

  let result: ConnectorSyncResult;
  if (fullDue) {
    result = await fullSync(newRun(), scopeKey);
  } else {
    try {
      result = await incrementalSync(newRun(), cursor);
    } catch (err) {
      if (!(err instanceof NeedsFullSync)) throw err;
      result = await fullSync(newRun(), scopeKey);
    }
  }

  await ensureDriveWatch(drive, source);
  return result;
};
