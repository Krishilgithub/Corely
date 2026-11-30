import { NextRequest } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { rateLimit } from "@/lib/rate-limit";
import { authFailure, holds } from "@/lib/compliance/http";
import { ExportRequestError, exportPublicSelect, requestDataExport } from "@/lib/compliance/export-jobs";
import { supabaseStorageConfigured } from "@/lib/compliance/storage";

export const dynamic = "force-dynamic";

const createSchema = z.object({ scope: z.enum(["user", "workspace"]) });

/**
 * GET /api/exports: your own exports in this workspace, plus every workspace export when you hold
 * settings:manage. POST { scope: "user" | "workspace" }: queue a new export (workspace needs
 * settings:manage). Files are built by the export.build job and expire after 7 days.
 */
export async function GET() {
  try {
    const { user } = await auth();
    const isAdmin = holds(user, Permissions.SETTINGS_MANAGE);
    const exports = await prisma.dataExport.findMany({
      where: {
        workspaceId: user.workspaceId,
        OR: [{ userId: user.id }, ...(isAdmin ? [{ scope: "workspace" }] : [])],
      },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: exportPublicSelect,
    });
    return successResponse({
      exports: exports.map((e) => ({ ...e, mine: e.userId === user.id })),
      canExportWorkspace: isAdmin,
      storage: supabaseStorageConfigured() ? "supabase" : "database",
    });
  } catch (error) {
    const denied = authFailure(error);
    if (denied) return denied;
    console.error("GET /api/exports error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const { user } = await auth();
    const parsed = createSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse("scope must be 'user' or 'workspace'", 400);
    if (parsed.data.scope === "workspace" && !holds(user, Permissions.SETTINGS_MANAGE)) {
      return errorResponse("Only workspace admins can export the whole workspace.", 403);
    }
    const rl = await rateLimit({ key: `export:${user.id}`, limit: 5, windowSec: 86_400 });
    if (!rl.success) return errorResponse("You can request 5 exports a day. Try again tomorrow.", 429);
    const created = await requestDataExport({ workspaceId: user.workspaceId, userId: user.id, scope: parsed.data.scope, request });
    return successResponse({ export: { ...created, mine: true } }, 201);
  } catch (error) {
    if (error instanceof ExportRequestError) return errorResponse(error.message, error.status);
    const denied = authFailure(error);
    if (denied) return denied;
    console.error("POST /api/exports error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
