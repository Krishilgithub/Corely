import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { errorResponse } from "@/lib/api-response";
import { logAudit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { authFailure } from "@/lib/compliance/http";
import { auditFiltersFrom, auditWhere } from "../query";

export const dynamic = "force-dynamic";

/** Rows per CSV download. Narrow the date range for more. */
const MAX_ROWS = 50_000;
const BATCH = 2000;

/** Spreadsheet-safe CSV cell: quoted, and formula-looking values prefixed so Excel doesn't run them. */
function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/**
 * GET /api/audit-logs/export (audit:read): the filtered range as CSV (same filters as the list:
 * action, userId, from, to), oldest first, with the chain hashes so the file can be checked later.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await requirePermission(Permissions.AUDIT_READ);
    const rl = await rateLimit({ key: `audit-export:${user.id}`, limit: 10, windowSec: 600 });
    if (!rl.success) return errorResponse("Too many exports. Wait a few minutes and try again.", 429);

    const filters = auditFiltersFrom(new URL(req.url).searchParams);
    const where = auditWhere(user.workspaceId, filters);
    const header = ["time", "actor_id", "actor_name", "actor_email", "action", "target_type", "target_id", "details", "ip_address", "user_agent", "prev_hash", "hash"];
    const lines: string[] = [header.join(",")];
    let cursor: string | null = null;
    let count = 0;
    while (count < MAX_ROWS) {
      const rows: Array<{ id: string; createdAt: Date; userId: string | null; action: string; targetType: string | null; targetId: string | null; details: string; ipAddress: string | null; userAgent: string | null; prevHash: string | null; hash: string | null; user: { name: string | null; email: string } | null }> =
        await prisma.auditLog.findMany({
          where,
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: Math.min(BATCH, MAX_ROWS - count),
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          select: { id: true, createdAt: true, userId: true, action: true, targetType: true, targetId: true, details: true, ipAddress: true, userAgent: true, prevHash: true, hash: true, user: { select: { name: true, email: true } } },
        });
      if (rows.length === 0) break;
      for (const r of rows) {
        lines.push(
          [r.createdAt.toISOString(), r.userId, r.user?.name, r.user?.email, r.action, r.targetType, r.targetId, r.details, r.ipAddress, r.userAgent, r.prevHash, r.hash]
            .map(csvCell)
            .join(",")
        );
      }
      count += rows.length;
      cursor = rows[rows.length - 1].id;
      if (rows.length < BATCH) break;
    }

    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "audit.export",
      targetType: "audit_log",
      details: JSON.stringify({
        rows: count,
        action: filters.action ?? null,
        actor: filters.userId ?? null,
        from: filters.from?.toISOString() ?? null,
        to: filters.to?.toISOString() ?? null,
      }),
      request: req,
    });

    const name = `noviant-audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
    return new Response(lines.join("\r\n") + "\r\n", {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
        ...(count >= MAX_ROWS ? { "X-Truncated": "true" } : {}),
      },
    });
  } catch (error) {
    const denied = authFailure(error, "Only members with audit access can export the audit log.");
    if (denied) return denied;
    console.error("GET /api/audit-logs/export error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
