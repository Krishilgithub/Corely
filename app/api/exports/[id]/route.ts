import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { authFailure, holds } from "@/lib/compliance/http";
import { openExportBlob } from "@/lib/compliance/storage";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/exports/:id: download a ready export. Only the person who asked for it, or (for a
 * workspace export) a member holding settings:manage. Supabase-stored files redirect to a signed URL
 * valid for 60 seconds; database-stored ones stream from here.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { user } = await auth();
    const { id } = await params;
    if (!UUID_RE.test(id)) return errorResponse("Export not found", 404);
    const exp = await prisma.dataExport.findFirst({ where: { id, workspaceId: user.workspaceId } });
    const allowed = exp && (exp.userId === user.id || (exp.scope === "workspace" && holds(user, Permissions.SETTINGS_MANAGE)));
    if (!exp || !allowed) return errorResponse("Export not found", 404);
    if (exp.status !== "ready" || !exp.storagePath) return errorResponse("This export isn't ready to download.", 409);
    if (exp.expiresAt && exp.expiresAt <= new Date()) return errorResponse("This export has expired. Request a new one.", 410);

    const blob = await openExportBlob(exp.storagePath);
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "export.download",
      targetType: "data_export",
      targetId: exp.id,
      details: JSON.stringify({ scope: exp.scope }),
      request,
    });
    if (blob.kind === "redirect") {
      return NextResponse.redirect(blob.url, { status: 302, headers: { "Cache-Control": "no-store" } });
    }
    const name = `noviant-${exp.scope}-export-${exp.createdAt.toISOString().slice(0, 10)}.zip`;
    return new Response(new Uint8Array(blob.data), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Content-Length": String(blob.data.length),
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    console.error("GET /api/exports/:id error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
