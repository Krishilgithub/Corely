import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { logAudit, verifyAuditChain } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { authFailure } from "@/lib/compliance/http";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST /api/audit-logs/verify (audit:read): check the workspace's audit hash chain end to end. */
export async function POST(req: NextRequest) {
  try {
    const user = await requirePermission(Permissions.AUDIT_READ);
    const rl = await rateLimit({ key: `audit-verify:${user.workspaceId}`, limit: 10, windowSec: 600 });
    if (!rl.success) return errorResponse("Verification was run recently. Try again in a few minutes.", 429);
    const result = await verifyAuditChain(user.workspaceId);
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "audit.verify",
      targetType: "audit_log",
      details: JSON.stringify({ ok: result.ok, checked: result.checked, problems: result.problems }),
      request: req,
    });
    return successResponse(result);
  } catch (error) {
    const denied = authFailure(error, "Only members with audit access can verify the audit log.");
    if (denied) return denied;
    console.error("POST /api/audit-logs/verify error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
