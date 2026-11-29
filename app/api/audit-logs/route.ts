import { NextRequest } from "next/server";
import { auth } from "@/lib/auth-server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";

export const dynamic = "force-dynamic";

/**
 * GET /api/audit-logs
 * Returns workspace audit logs, newest first (admin only).
 * Query: limit (1-100, default 25), offset (rows to skip) or page (1-based),
 * action and userId filters. Always scoped to the caller's workspace.
 */
export async function GET(req: NextRequest) {
  try {
    const { user, workspace } = await auth();

    // Only admins can view audit logs
    if (user.role !== "admin") {
      return errorResponse("Only workspace admins can view the audit log.", 403);
    }

    const { searchParams } = new URL(req.url);
    const toInt = (v: string | null, fallback: number) => {
      const n = parseInt(v ?? "", 10);
      return Number.isFinite(n) ? n : fallback;
    };
    const limit = Math.min(100, Math.max(1, toInt(searchParams.get("limit"), 25)));
    // Either ?offset=N or the older ?page=N (1-based). offset wins when both are sent.
    const offsetParam = searchParams.get("offset");
    const skip = offsetParam !== null
      ? Math.max(0, toInt(offsetParam, 0))
      : (Math.max(1, toInt(searchParams.get("page"), 1)) - 1) * limit;
    const page = Math.floor(skip / limit) + 1;
    const action = searchParams.get("action") || undefined;
    const userId = searchParams.get("userId") || undefined;

    const where = {
      workspaceId: workspace.id,
      ...(action ? { action } : {}),
      ...(userId ? { userId } : {}),
    };

    const [logs, total, actionRows] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
        include: {
          user: {
            select: { id: true, name: true, email: true, role: true },
          },
        },
      }),
      prisma.auditLog.count({ where }),
      // Every action name used in this workspace, for the filter menu.
      prisma.auditLog.findMany({
        where: { workspaceId: workspace.id },
        distinct: ["action"],
        select: { action: true },
        orderBy: { action: "asc" },
      }),
    ]);

    return successResponse({
      logs,
      actions: actionRows.map((r) => r.action),
      pagination: {
        page,
        limit,
        offset: skip,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") return errorResponse("Unauthorized", 401);
    console.error("GET /api/audit-logs error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
