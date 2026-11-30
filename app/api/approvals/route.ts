/**
 * GET /api/approvals?status=pending|decided|all — the caller's Approvals inbox: workflow approvals
 * they may decide (as the workflow owner or with workflows:approve) and their own Ask proposals.
 * Workspace-scoped; nobody sees another member's Ask proposals.
 * `messageIds=a,b` (with status=all) returns the proposals attached to those Ask answers, so a
 * reopened conversation shows its proposal cards again.
 */
import { auth } from "@/lib/auth-server";
import { prisma } from "@/lib/db";
import { successResponse } from "@/lib/api-response";
import { countPendingFor, decidableWhere } from "@/lib/workflows/approvals";
import { routeError, UUID_RE } from "@/app/api/workflows/schema";
import { serializeApprovals } from "./helpers";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const { user } = await auth();
    const url = new URL(req.url);
    const status = url.searchParams.get("status") ?? "pending";
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 50));
    const statusWhere =
      status === "pending"
        ? { status: "pending", OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }
        : status === "decided"
          ? { status: { not: "pending" } }
          : {};
    const messageIds = (url.searchParams.get("messageIds") ?? "").split(",").filter((id) => UUID_RE.test(id)).slice(0, 100);
    const rows = await prisma.approval.findMany({
      where: { AND: [decidableWhere(user), statusWhere, ...(messageIds.length ? [{ chatMessageId: { in: messageIds }, runId: null }] : [])] },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return successResponse({ approvals: await serializeApprovals(rows, user), pendingCount: await countPendingFor(user) });
  } catch (error) {
    return routeError(error, "GET /api/approvals");
  }
}
