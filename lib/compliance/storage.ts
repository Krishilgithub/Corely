/**
 * Where finished data exports (ZIP files) live (ENT-18).
 *
 * - Supabase Storage, private bucket `exports` (create it in the Supabase dashboard, NOT public),
 *   when NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set. Downloads use a signed URL
 *   valid for 60 seconds, handed out only by the authenticated download route.
 * - Otherwise the database: the ZIP is stored base64-encoded in data_exports.storage_path
 *   ("db:<base64>"), capped at EXPORT_DB_MAX_BYTES (default 8 MB) so the row stays reasonable.
 *   Set EXPORT_STORAGE=db to force this even when Supabase is configured.
 *
 * storage_path forms: "supabase:<bucket>/<object path>" | "db:<base64>".
 */
import { supabaseAdmin } from "@/lib/supabase";

export const EXPORT_BUCKET = "exports";
export const SIGNED_URL_TTL_SEC = 60;

export function supabaseStorageConfigured(): boolean {
  if (process.env.EXPORT_STORAGE === "db") return false;
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

export function dbExportMaxBytes(): number {
  const n = Number(process.env.EXPORT_DB_MAX_BYTES);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 8 * 1024 * 1024;
}

export class ExportTooLargeError extends Error {
  constructor(size: number, max: number) {
    super(
      `The export is ${(size / 1048576).toFixed(1)} MB, over the ${(max / 1048576).toFixed(0)} MB that can be kept in the database. ` +
        `Configure Supabase Storage (bucket "${EXPORT_BUCKET}") to export larger workspaces.`
    );
    this.name = "ExportTooLargeError";
  }
}

/** Store a finished ZIP and return its storage_path. */
export async function storeExportBlob(input: { exportId: string; workspaceId: string; zip: Buffer }): Promise<string> {
  if (supabaseStorageConfigured()) {
    const objectPath = `${input.workspaceId}/${input.exportId}.zip`;
    const { error } = await supabaseAdmin.storage.from(EXPORT_BUCKET).upload(objectPath, input.zip, {
      contentType: "application/zip",
      upsert: true,
    });
    if (error) throw new Error(`Supabase Storage upload failed (bucket "${EXPORT_BUCKET}"): ${error.message}`);
    return `supabase:${EXPORT_BUCKET}/${objectPath}`;
  }
  const max = dbExportMaxBytes();
  if (input.zip.length > max) throw new ExportTooLargeError(input.zip.length, max);
  return `db:${input.zip.toString("base64")}`;
}

function parseSupabasePath(storagePath: string): { bucket: string; objectPath: string } | null {
  if (!storagePath.startsWith("supabase:")) return null;
  const rest = storagePath.slice("supabase:".length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  return { bucket: rest.slice(0, slash), objectPath: rest.slice(slash + 1) };
}

export type ExportDownload = { kind: "redirect"; url: string } | { kind: "bytes"; data: Buffer };

/** How to hand a stored export to the person downloading it. */
export async function openExportBlob(storagePath: string): Promise<ExportDownload> {
  const sb = parseSupabasePath(storagePath);
  if (sb) {
    const { data, error } = await supabaseAdmin.storage.from(sb.bucket).createSignedUrl(sb.objectPath, SIGNED_URL_TTL_SEC, { download: true });
    if (error || !data?.signedUrl) throw new Error(`Could not sign the download link: ${error?.message ?? "no URL"}`);
    return { kind: "redirect", url: data.signedUrl };
  }
  if (storagePath.startsWith("db:")) return { kind: "bytes", data: Buffer.from(storagePath.slice(3), "base64") };
  throw new Error("Unknown export storage location");
}

export async function deleteExportBlob(storagePath: string | null | undefined): Promise<void> {
  if (!storagePath) return;
  const sb = parseSupabasePath(storagePath);
  if (sb) {
    const { error } = await supabaseAdmin.storage.from(sb.bucket).remove([sb.objectPath]);
    if (error) throw new Error(`Supabase Storage delete failed: ${error.message}`);
  }
  // db: blobs go away with the row update / delete.
}

/** Delete every stored export file of a workspace (workspace purge). */
export async function deleteWorkspaceExportBlobs(workspaceId: string, storagePaths: (string | null)[]): Promise<void> {
  for (const p of storagePaths) await deleteExportBlob(p).catch(() => {});
  if (supabaseStorageConfigured()) {
    // Anything left under the workspace's folder (e.g. a partial upload).
    const { data } = await supabaseAdmin.storage.from(EXPORT_BUCKET).list(workspaceId, { limit: 1000 });
    if (data?.length) await supabaseAdmin.storage.from(EXPORT_BUCKET).remove(data.map((f) => `${workspaceId}/${f.name}`));
  }
}
