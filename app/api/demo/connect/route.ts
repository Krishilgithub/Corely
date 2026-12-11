/**
 * POST /api/demo/connect { type } — in a demo workspace, connect a source of `type` with sample data
 * (no OAuth) and start syncing it right away. Connecting a type that is already connected syncs it again.
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { createDemoSource, demoSpecFor, isDemoWorkspace } from "@/lib/demo";
import { demoRouteError, startDemoSyncs } from "@/lib/demo/start";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

const schema = z.object({ type: z.string().trim().min(1).max(64) });

export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.SOURCES_WRITE);
    if (!(await isDemoWorkspace(user.workspaceId))) return errorResponse("Demo connections only work in a demo workspace.", 400);
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success || !demoSpecFor(parsed.data.type)) return errorResponse("The demo has no sample data for that connector.", 400);
    const type = parsed.data.type;

    const source =
      (await prisma.source.findFirst({ where: { workspaceId: user.workspaceId, type }, select: { id: true, workspaceId: true, type: true, name: true } })) ??
      (await createDemoSource(user.workspaceId, user.id, type));
    if (!source) return errorResponse("The demo has no sample data for that connector.", 400);

    await startDemoSyncs([source]);
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "source.connect",
      details: `Connected the demo ${source.name} source`,
      targetType: "source",
      targetId: source.id,
      request,
    });
    return successResponse({ source }, 202);
  } catch (error) {
    return demoRouteError(error, "POST /api/demo/connect");
  }
}
