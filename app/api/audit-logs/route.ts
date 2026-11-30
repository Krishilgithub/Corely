import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { authFailure } from "@/lib/compliance/http";
import { readRetention } from "@/lib/compliance/retention";
import { auditFiltersFrom, auditWhere } from "./query";

export const dynamic = "force-dynamic";

/**
 * GET /api/audit-logs (audit:read)
 * Workspace audit log, newest first. Query: limit (1-100, default 25), offset or page (1-based),
 * action, userId (actor), from / to (yyyy-mm-dd, inclusive, or ISO). Always scoped to the caller's
 * workspace. Also returns the action and actor lists for the filter menus and the retention period.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await requirePermission(Permissions.AUDIT_READ);
    const workspaceId = user.workspaceId;

    const { searchParams } = new URL(req.url);
    const toInt = (v: string | null, fallback: number) => {
      const n = parseInt(v ?? "", 10);
      return Number.isFinite(n) ? n : fallback;
    };
    const limit = Math.min(100, Math.max(1, toInt(searchParams.get("limit"), 25)));
    const offsetParam = searchParams.get("offset");
    const skip = offsetParam !== null
      ? Math.max(0, toInt(offsetParam, 0))
      : (Math.max(1, toInt(searchParams.get("page"), 1)) - 1) * limit;
    const page = Math.floor(skip / limit) + 1;
    const where = auditWhere(workspaceId, auditFiltersFrom(searchParams));

    const [logs, total, actionRows, actorRows, workspace] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take: limit,
        select: {
          id: true,
          action: true,
          details: true,
          createdAt: true,
          ipAddress: true,
          userAgent: true,
          targetType: true,
          targetId: true,
          hash: true,
          user: { select: { id: true, name: true, email: true } },
        },
      }),
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where: { workspaceId },
        distinct: ["action"],
        select: { action: true },
        orderBy: { action: "asc" },
      }),
      prisma.auditLog.findMany({
        where: { workspaceId, userId: { not: null } },
        distinct: ["userId"],
        select: { user: { select: { id: true, name: true, email: true } } },
      }),
      prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } }),
    ]);

    return successResponse({
      logs,
      actions: actionRows.map((r) => r.action),
      actors: actorRows
        .map((r) => r.user)
        .filter((u): u is NonNullable<typeof u> => !!u)
        .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email)),
      retentionDays: readRetention(workspace?.settings).auditLogDays,
      pagination: {
        page,
        limit,
        offset: skip,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    const denied = authFailure(error, "Only members with audit access can view the audit log.");
    if (denied) return denied;
    console.error("GET /api/audit-logs error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
