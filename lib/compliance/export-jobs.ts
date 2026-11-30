/**
 * Requesting and building data exports (ENT-18). Routes call requestDataExport; the `export.build`
 * job calls runExportJob. See lib/compliance/export.ts for what each export contains.
 */
import { prisma } from "@/lib/db";
import { enqueue, PermanentJobError } from "@/lib/jobs/queue";
import { logAudit } from "@/lib/audit";
import { createNotification } from "@/lib/notifications";
import { buildUserExport, buildWorkspaceExport, exportExpiry } from "./export";
import { ExportTooLargeError, storeExportBlob } from "./storage";

export const EXPORT_BUILD_JOB = "export.build";
export type ExportScope = "user" | "workspace";

export class ExportRequestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "ExportRequestError";
  }
}

/** Fields safe to send to the browser (never storage_path, which may hold the whole file). */
export const exportPublicSelect = {
  id: true,
  scope: true,
  status: true,
  sizeBytes: true,
  error: true,
  createdAt: true,
  expiresAt: true,
  userId: true,
} as const;

export async function requestDataExport(input: {
  workspaceId: string;
  userId: string;
  scope: ExportScope;
  request?: Request | null;
}) {
  const active = await prisma.dataExport.findFirst({
    where: { workspaceId: input.workspaceId, userId: input.userId, scope: input.scope, status: { in: ["queued", "running"] } },
    select: { id: true },
  });
  if (active) throw new ExportRequestError("An export like this is already being prepared.", 409);

  const created = await prisma.dataExport.create({
    data: { workspaceId: input.workspaceId, userId: input.userId, scope: input.scope, status: "queued" },
    select: exportPublicSelect,
  });
  await enqueue(EXPORT_BUILD_JOB, { exportId: created.id }, { workspaceId: input.workspaceId, dedupeKey: `${EXPORT_BUILD_JOB}:${created.id}`, maxAttempts: 3 });
  await logAudit({
    workspaceId: input.workspaceId,
    userId: input.userId,
    action: "export.create",
    targetType: "data_export",
    targetId: created.id,
    details: JSON.stringify({ scope: input.scope }),
    request: input.request,
  });
  return created;
}

/** Build one export. Called by the job runner. */
export async function runExportJob(payload: { exportId?: unknown }, opts: { finalAttempt?: boolean } = {}): Promise<{ sizeBytes: number } | { skipped: string }> {
  const exportId = typeof payload.exportId === "string" ? payload.exportId : null;
  if (!exportId) throw new PermanentJobError("export.build needs an exportId");
  const exp = await prisma.dataExport.findUnique({ where: { id: exportId }, select: { id: true, workspaceId: true, userId: true, scope: true, status: true } });
  if (!exp) return { skipped: "export_deleted" };
  if (exp.status === "ready" || exp.status === "expired") return { skipped: exp.status };
  if (!exp.userId) {
    await prisma.dataExport.update({ where: { id: exp.id }, data: { status: "failed", error: "The person who asked for this export no longer exists." } });
    return { skipped: "no_user" };
  }

  await prisma.dataExport.update({ where: { id: exp.id }, data: { status: "running", error: null } });
  try {
    const zip = exp.scope === "workspace" ? await buildWorkspaceExport(exp.workspaceId, exp.userId) : await buildUserExport(exp.workspaceId, exp.userId);
    const storagePath = await storeExportBlob({ exportId: exp.id, workspaceId: exp.workspaceId, zip });
    await prisma.dataExport.update({
      where: { id: exp.id },
      data: { status: "ready", storagePath, sizeBytes: zip.length, expiresAt: exportExpiry() },
    });
    await createNotification({
      workspaceId: exp.workspaceId,
      userId: exp.userId,
      title: "Your data export is ready",
      message: `Download it from Settings → Data & privacy within 7 days.`,
      iconType: "Database",
      link: "/dashboard/settings/data",
    });
    return { sizeBytes: zip.length };
  } catch (err) {
    const permanent = err instanceof ExportTooLargeError;
    const message = permanent ? (err as Error).message : "Building the export failed. Try again later.";
    // Transient failures go back to "queued" while the job still has attempts left.
    const failed = permanent || opts.finalAttempt !== false;
    await prisma.dataExport.update({ where: { id: exp.id }, data: { status: failed ? "failed" : "queued", error: failed ? message : null } });
    if (permanent) throw new PermanentJobError(message);
    throw err;
  }
}
