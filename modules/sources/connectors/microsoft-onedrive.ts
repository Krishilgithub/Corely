/**
 * OneDrive & SharePoint connector (CON-19, with CON-02/05/06/13/16 built in). Microsoft Graph,
 * delegated Files.Read.All + Sites.Read.All.
 *
 * Drives: the connected person's OneDrive, plus the document libraries of SharePoint sites:
 * Source.config.siteIds when set, else the sites the person follows in SharePoint (/me/followedSites).
 * Source.config.includePersonalDrive=false leaves the OneDrive out; config.driveIds narrows to drives.
 *
 * Files: PDF, Word, Excel, PowerPoint, text, Markdown, CSV (shared parsers, modules/sources/parsers),
 * up to INGEST_MAX_FILE_BYTES. One document per file (externalId "<driveId>:<itemId>"). A file whose
 * cTag (content version) is unchanged is not downloaded again.
 *
 * Full sync (first run, drive list changed, weekly): /drives/{id}/root/delta from scratch per drive,
 * then purgeUnseen. Incremental: the stored deltaLink per drive (with deltashowremovedasdeleted and
 * deltashowsharingchanges so deletions and sharing changes come through); `deleted` items are removed.
 * An expired delta token (410 resyncRequired) falls back to a full sync.
 *
 * Access: each file's effective permissions (GET …/permissions, 20 per $batch) mapped by
 * microsoft-acl.ts: people by Entra id + email, groups by id (expanded with MICROSOFT_EXPAND_GROUPS),
 * "anyone" links → public, organization links → the account's email domain.
 */
import { prisma } from "@/lib/db";
import type { ConnectorSync, ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { deleteDocuments, purgeUnseen, upsertDocument, type DocumentAccessInput } from "@/modules/sources/pipeline";
import { checkFileSize, extractText, fileKind, FileTooLargeError, formatBytes, maxFileBytes, UnsupportedFileError } from "@/modules/sources/parsers";
import {
  configOf,
  cursorOf,
  DeltaExpiredError,
  GraphClient,
  GraphError,
  graphClientForSource,
  groupExpansionEnabled,
  isForbidden,
  isNotFound,
  loadMicrosoftSource,
  mapPool,
  mergeSyncCursor,
  MicrosoftReconnectError,
  MICROSOFT_PROVIDER,
  shortError,
} from "./microsoft-graph";
import { GroupExpander, permissionsToAccess, type AclContext, type GraphPermission } from "./microsoft-acl";
import { ensureGraphSubscriptionsQuietly } from "./microsoft-subscriptions";

export const FULL_RESYNC_MS = 7 * 24 * 3600_000;
const CONCURRENCY = 3;
const MAX_RETRY_IDS = 500;
const MAX_SUBSCRIBED_DRIVES = 20;
const DELTA_PREFER = { Prefer: "deltashowremovedasdeleted, deltatraversepermissiongaps, deltashowsharingchanges" };

export function maxDrives(): number {
  const n = Number(process.env.MICROSOFT_MAX_DRIVES);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 500) : 50;
}

export interface DriveRef {
  id: string;
  name: string;
  webUrl?: string | null;
  kind: "personal" | "site";
  siteId?: string;
  siteName?: string;
}

export interface DriveItem {
  id: string;
  name?: string;
  size?: number;
  webUrl?: string;
  cTag?: string;
  lastModifiedDateTime?: string;
  file?: { mimeType?: string } | null;
  folder?: unknown;
  package?: unknown;
  root?: unknown;
  remoteItem?: unknown;
  deleted?: { state?: string } | null;
  parentReference?: { id?: string; path?: string; driveId?: string } | null;
  "@removed"?: unknown;
}

export interface OneDriveCursor {
  /** deltaLink per drive id. */
  drives?: Record<string, string>;
  drivesKey?: string;
  fullSyncedAt?: string;
  /** "<driveId>:<itemId>" of files that failed; retried next run. */
  retry?: string[];
}

export function itemExternalId(driveId: string, itemId: string): string {
  return `${driveId}:${itemId}`;
}

/** Human path of the parent folder: "/drive/root:/Projects/Atlas" → "Projects/Atlas". */
export function folderPath(item: DriveItem): string | null {
  const p = item.parentReference?.path;
  if (!p) return null;
  const i = p.indexOf("root:");
  const rest = i >= 0 ? p.slice(i + 5) : p;
  return decodeURIComponent(rest.replace(/^\/+/, "")) || null;
}

// ── Drives ───────────────────────────────────────────────────────────────────

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim().length > 0) : [];
}

export async function listDrives(client: GraphClient, config: Record<string, unknown>): Promise<{ drives: DriveRef[]; notes: string[] }> {
  const drives: DriveRef[] = [];
  const notes: string[] = [];
  if (config.includePersonalDrive !== false) {
    try {
      const d = await client.get<{ id: string; name?: string; webUrl?: string }>("/me/drive?$select=id,name,webUrl,driveType");
      drives.push({ id: d.id, name: d.name || "OneDrive", webUrl: d.webUrl, kind: "personal" });
    } catch (err) {
      if (err instanceof MicrosoftReconnectError) throw err;
      if (!(isNotFound(err) || isForbidden(err))) throw err;
      notes.push("this account has no OneDrive");
    }
  }

  let sites: Array<{ id: string; displayName?: string }> = stringList(config.siteIds).map(id => ({ id }));
  if (!sites.length && config.includeFollowedSites !== false) {
    try {
      sites = await client.collect<{ id: string; displayName?: string }>("/me/followedSites?$select=id,displayName,webUrl", { max: 200 });
    } catch (err) {
      if (err instanceof MicrosoftReconnectError) throw err;
      if (!(isNotFound(err) || isForbidden(err))) throw err;
    }
  }
  for (const site of sites) {
    try {
      const libs = await client.collect<{ id: string; name?: string; webUrl?: string; driveType?: string }>(
        `/sites/${encodeURIComponent(site.id)}/drives?$select=id,name,webUrl,driveType`
      );
      for (const lib of libs) {
        if (lib.driveType && lib.driveType !== "documentLibrary") continue;
        drives.push({ id: lib.id, name: lib.name || "Documents", webUrl: lib.webUrl, kind: "site", siteId: site.id, siteName: site.displayName });
      }
    } catch (err) {
      if (err instanceof MicrosoftReconnectError) throw err;
      if (!(isNotFound(err) || isForbidden(err))) throw err;
      notes.push(`a SharePoint site could not be read (${err instanceof GraphError ? err.status : "error"})`);
    }
  }

  const only = new Set(stringList(config.driveIds));
  const unique = new Map<string, DriveRef>();
  for (const d of drives) if (!only.size || only.has(d.id)) unique.set(d.id, d);
  const list = [...unique.values()];
  if (list.length > maxDrives()) notes.push(`only the first ${maxDrives()} of ${list.length} drives are synced`);
  return { drives: list.slice(0, maxDrives()), notes };
}

// ── SharePoint site picker (GET /api/sources/:id/sites) ─────────────────────

export interface SharePointSiteOption {
  id: string;
  name: string;
  webUrl: string | null;
  /** The connected person follows the site in SharePoint (synced by default). */
  followed: boolean;
}

/** Most sites the picker lists (followed sites first, then search results). */
export const MAX_SITE_OPTIONS = 500;

/**
 * SharePoint sites the connected account can read, for the site picker: the sites it follows, plus
 * the sites Graph's site search finds (`search=*` lists every site the person can see; a query
 * narrows it). Personal OneDrive sites are left out: the personal drive is synced anyway.
 */
export async function listSharePointSites(client: GraphClient, query = ""): Promise<{ sites: SharePointSiteOption[]; truncated: boolean }> {
  type GraphSite = { id?: string; displayName?: string | null; name?: string | null; webUrl?: string | null; isPersonalSite?: boolean };
  const byId = new Map<string, SharePointSiteOption>();
  const add = (site: GraphSite, followed: boolean) => {
    if (!site.id || site.isPersonalSite || /\/personal\//i.test(site.webUrl ?? "")) return;
    const prev = byId.get(site.id);
    byId.set(site.id, {
      id: site.id,
      name: site.displayName || site.name || prev?.name || site.webUrl || site.id,
      webUrl: site.webUrl ?? prev?.webUrl ?? null,
      followed: followed || !!prev?.followed,
    });
  };
  try {
    for (const s of await client.collect<GraphSite>("/me/followedSites?$select=id,displayName,name,webUrl", { max: 200 })) add(s, true);
  } catch (err) {
    if (err instanceof MicrosoftReconnectError) throw err;
    if (!(isNotFound(err) || isForbidden(err))) throw err;
  }
  const q = query.trim().replace(/["\\]/g, " ").slice(0, 100) || "*";
  const found = await client.collect<GraphSite>(`/sites?search=${encodeURIComponent(q)}&$select=id,displayName,name,webUrl,isPersonalSite`, {
    max: MAX_SITE_OPTIONS + 1,
  });
  for (const s of found) add(s, false);
  const sites = [...byId.values()].sort((a, b) => Number(b.followed) - Number(a.followed) || a.name.localeCompare(b.name));
  return { sites: sites.slice(0, MAX_SITE_OPTIONS), truncated: found.length > MAX_SITE_OPTIONS || sites.length > MAX_SITE_OPTIONS };
}

// ── Run state ────────────────────────────────────────────────────────────────

interface DriveRun {
  client: GraphClient;
  sourceId: string;
  runId: string;
  acl: AclContext;
  groups: GroupExpander | null;
  incremental: boolean;
  failed: Set<string>;
  failures: number;
  skipped: Map<string, number>;
  toDelete: Set<string>;
}

function noteSkip(run: DriveRun, reason: string) {
  run.skipped.set(reason, (run.skipped.get(reason) ?? 0) + 1);
}

function summary(run: DriveRun, notes: string[]): ConnectorSyncResult {
  const parts: string[] = [];
  if (run.failures) parts.push(`${run.failures} file${run.failures === 1 ? "" : "s"} could not be read and will be retried`);
  const skips = [...run.skipped.entries()].map(([reason, n]) => `${n} file${n === 1 ? "" : "s"} ${reason}`);
  if (skips.length) parts.push(`skipped ${skips.join(", ")}`);
  if (run.groups?.wasDenied) parts.push("group members could not be read (GroupMember.Read.All needs admin consent), so files shared with groups are visible only to you");
  parts.push(...notes);
  if (!parts.length) return {};
  return { status: run.failures ? "partial" : undefined, error: `${parts.join("; ")}.` };
}

// ── Items ────────────────────────────────────────────────────────────────────

/** Whether a delta entry is a file we index (else: folders, OneNote packages, the root…). */
export function isIndexableFile(item: DriveItem): boolean {
  if (item.deleted || item["@removed"] || !item.file || item.folder || item.package || item.root || item.remoteItem) return false;
  return fileKind({ mimeType: item.file.mimeType, fileName: item.name }) !== null;
}

async function fetchPermissions(run: DriveRun, driveId: string, items: DriveItem[]): Promise<Map<string, GraphPermission[] | null>> {
  const responses = await run.client.batch(
    items.map(item => ({ id: item.id, method: "GET" as const, url: `/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(item.id)}/permissions` }))
  );
  const out = new Map<string, GraphPermission[] | null>();
  for (const item of items) {
    const r = responses.get(item.id);
    if (r?.status === 401) throw new MicrosoftReconnectError("OneDrive & SharePoint", "permissions request unauthorized");
    out.set(item.id, r && r.status === 200 ? (((r.body as { value?: GraphPermission[] } | undefined)?.value ?? []) as GraphPermission[]) : null);
  }
  return out;
}

async function indexFile(run: DriveRun, drive: DriveRef, item: DriveItem, permissions: GraphPermission[] | null): Promise<void> {
  const externalId = itemExternalId(drive.id, item.id);
  const kind = fileKind({ mimeType: item.file?.mimeType, fileName: item.name })!;
  const title = item.name || "Untitled";
  const existing = await prisma.document.findUnique({
    where: { sourceId_externalId: { sourceId: run.sourceId, externalId } },
    select: { rawContent: true, indexStatus: true, metadata: true },
  });

  // Permissions we could not read: keep the last known access (undefined), or the owner alone for a new file.
  let access: DocumentAccessInput | undefined;
  if (permissions) {
    const mapped = permissionsToAccess(permissions, run.acl);
    access = run.groups ? await run.groups.expand(mapped) : mapped.access;
  } else if (!existing) {
    access = permissionsToAccess([], run.acl).access;
  }

  const storedTag = (existing?.metadata as { ctag?: unknown } | null)?.ctag;
  let content: string;
  if (existing?.indexStatus === "indexed" && existing.rawContent && item.cTag && storedTag === item.cTag) {
    content = existing.rawContent;
  } else {
    try {
      checkFileSize(item.size);
      const bytes = await run.client.download(`/drives/${encodeURIComponent(drive.id)}/items/${encodeURIComponent(item.id)}/content`, maxFileBytes());
      content = await extractText({ data: bytes, mimeType: item.file?.mimeType, fileName: item.name });
    } catch (err) {
      if (err instanceof MicrosoftReconnectError) throw err;
      if (err instanceof FileTooLargeError || (err instanceof GraphError && err.status === 413)) {
        noteSkip(run, `larger than ${formatBytes(maxFileBytes())}`);
        if (run.incremental && existing) run.toDelete.add(externalId);
        return;
      }
      if (err instanceof UnsupportedFileError) return;
      if (err instanceof GraphError && err.status === 404) {
        run.toDelete.add(externalId);
        return;
      }
      if (!(err instanceof GraphError)) {
        // Damaged or password-protected file: retrying will not help.
        noteSkip(run, "that could not be read");
        return;
      }
      console.warn(`[OneDrive] File in drive ${drive.id.slice(0, 8)}… failed: ${shortError(err)}`);
      run.failures++;
      run.failed.add(externalId);
      if (existing?.rawContent) {
        // Keep the stored copy so a full run's purge does not drop it.
        await upsertDocument({ runId: run.runId, sourceId: run.sourceId, externalId, title, url: item.webUrl ?? null, fileType: kind, content: existing.rawContent }).catch(() => undefined);
      }
      return;
    }
  }
  if (!content.trim()) {
    if (run.incremental && existing) run.toDelete.add(externalId);
    return;
  }
  const path = folderPath(item);
  await upsertDocument({
    runId: run.runId,
    sourceId: run.sourceId,
    externalId,
    title,
    url: item.webUrl ?? null,
    fileType: kind,
    content,
    sourceUpdatedAt: item.lastModifiedDateTime ? new Date(item.lastModifiedDateTime) : null,
    access,
    metadata: {
      provider: MICROSOFT_PROVIDER,
      scopes: item.parentReference?.id ? [{ type: "folder", id: item.parentReference.id, name: path ?? drive.name }] : [],
      source_type: "microsoft_onedrive",
      document_title: title,
      file_type: kind,
      url: item.webUrl ?? null,
      drive_id: drive.id,
      drive_name: drive.name,
      item_id: item.id,
      ctag: item.cTag ?? null,
      folder_path: path,
      ...(drive.siteId ? { site_id: drive.siteId, site_name: drive.siteName ?? null } : {}),
    },
  });
}

async function processItems(run: DriveRun, drive: DriveRef, items: DriveItem[]): Promise<void> {
  const files: DriveItem[] = [];
  for (const item of items) {
    if (item.deleted || item["@removed"]) {
      run.toDelete.add(itemExternalId(drive.id, item.id));
      continue;
    }
    if (item.folder || item.root || item.package || item.remoteItem) continue;
    if (!item.file) continue;
    if (!isIndexableFile(item)) {
      // Renamed to an unsupported type: drop what we had.
      if (run.incremental) run.toDelete.add(itemExternalId(drive.id, item.id));
      continue;
    }
    files.push(item);
  }
  if (!files.length) return;
  let permissions: Map<string, GraphPermission[] | null>;
  try {
    permissions = await fetchPermissions(run, drive.id, files);
  } catch (err) {
    if (err instanceof MicrosoftReconnectError) throw err;
    console.warn(`[OneDrive] Permissions batch failed: ${shortError(err)}`);
    permissions = new Map();
  }
  await mapPool(files, CONCURRENCY, item => indexFile(run, drive, item, permissions.get(item.id) ?? null));
}

async function walkDrive(run: DriveRun, drive: DriveRef, link: string | null): Promise<string | null> {
  const url = link ?? `/drives/${encodeURIComponent(drive.id)}/root/delta`;
  return run.client.delta<DriveItem>(url, items => processItems(run, drive, items), DELTA_PREFER);
}

async function retryFailed(run: DriveRun, drives: DriveRef[], ids: string[]): Promise<void> {
  const byId = new Map(drives.map(d => [d.id, d]));
  for (const externalId of ids.slice(0, MAX_RETRY_IDS)) {
    const i = externalId.indexOf(":");
    const drive = byId.get(externalId.slice(0, i));
    if (!drive) continue;
    try {
      const item = await run.client.get<DriveItem>(`/drives/${encodeURIComponent(drive.id)}/items/${encodeURIComponent(externalId.slice(i + 1))}`);
      await processItems(run, drive, [item]);
    } catch (err) {
      if (err instanceof MicrosoftReconnectError) throw err;
      if (isNotFound(err)) run.toDelete.add(externalId);
      else run.failed.add(externalId);
    }
  }
}

// ── Entry point ───────────────────────────────────────────────────────────────

export const syncMicrosoftOnedrive: ConnectorSync = async (sourceId: string, ctx: ConnectorSyncContext) => {
  const source = await loadMicrosoftSource(sourceId, "microsoft_onedrive");
  const client = await graphClientForSource(source);
  const config = configOf(source);
  const me = await client.get<{ id: string; mail?: string | null; userPrincipalName?: string | null }>("/me?$select=id,mail,userPrincipalName");
  const ownerEmail = (me.mail ?? config.email ?? null)?.toLowerCase() ?? null;

  const { drives, notes } = await listDrives(client, config);
  const drivesKey = drives.map(d => d.id).sort().join(",");
  const cursor = cursorOf<OneDriveCursor>(source);
  const fullSyncedAt = cursor.fullSyncedAt ? Date.parse(cursor.fullSyncedAt) : NaN;
  const fullDue = !cursor.drives || cursor.drivesKey !== drivesKey || !Number.isFinite(fullSyncedAt) || Date.now() - fullSyncedAt > FULL_RESYNC_MS;

  const newRun = (incremental: boolean): DriveRun => ({
    client,
    sourceId,
    runId: ctx.runId,
    acl: { ownerEmail, ownerId: me.id },
    // Group members go to external_group_members (W4: retrieval resolves external_group principals).
    groups: groupExpansionEnabled() ? new GroupExpander(client, 5000, { workspaceId: source.workspaceId }) : null,
    incremental,
    failed: new Set(),
    failures: 0,
    skipped: new Map(),
    toDelete: new Set(),
  });

  let result: ConnectorSyncResult | null = null;
  if (!fullDue) {
    const run = newRun(true);
    try {
      const links: Record<string, string> = { ...(cursor.drives ?? {}) };
      for (const drive of drives) {
        const link = await walkDrive(run, drive, links[drive.id] ?? null);
        if (link) links[drive.id] = link;
      }
      await retryFailed(run, drives, cursor.retry ?? []);
      if (run.toDelete.size) await deleteDocuments({ runId: ctx.runId, sourceId, externalIds: [...run.toDelete] });
      await mergeSyncCursor(sourceId, { drives: links, retry: [...run.failed].slice(0, MAX_RETRY_IDS) });
      result = summary(run, notes);
    } catch (err) {
      if (!(err instanceof DeltaExpiredError)) throw err;
      console.info(`[OneDrive] Source ${sourceId}: delta token expired, running a full sync.`);
    }
  }

  if (!result) {
    const run = newRun(false);
    const links: Record<string, string> = {};
    let complete = true;
    for (const drive of drives) {
      try {
        const link = await walkDrive(run, drive, null);
        if (link) links[drive.id] = link;
      } catch (err) {
        if (err instanceof MicrosoftReconnectError || !(err instanceof GraphError) || !(isForbidden(err) || isNotFound(err))) throw err;
        complete = false;
        notes.push(`drive "${drive.name}" could not be read (${err.status})`);
      }
    }
    // A drive we could not list keeps its documents until it can be read again.
    if (complete) await purgeUnseen({ runId: ctx.runId, sourceId });
    if (run.toDelete.size) await deleteDocuments({ runId: ctx.runId, sourceId, externalIds: [...run.toDelete] });
    await mergeSyncCursor(sourceId, {
      drives: links,
      drivesKey,
      fullSyncedAt: complete ? new Date().toISOString() : undefined,
      retry: [...run.failed].slice(0, MAX_RETRY_IDS),
    });
    result = summary(run, notes);
  }

  const resources = drives
    .slice(0, MAX_SUBSCRIBED_DRIVES)
    .map(d => (d.kind === "personal" ? "me/drive/root" : `drives/${d.id}/root`));
  await ensureGraphSubscriptionsQuietly(client, source, resources);
  return result;
};
