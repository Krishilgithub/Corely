/**
 * POST /api/approvals/:id/decide — { decision: "approve" | "reject", reason?, payload? }
 * Approving executes the action right away (as the workflow owner, or as the asker for an Ask
 * proposal) and resumes the workflow run; rejecting cancels the run. `payload` lets the asker edit an
 * Ask proposal before confirming; it is validated against the action's schema again.
 * Who may decide: lib/workflows/approvals.ts canDecide. Rate limited; audited.
 */
import { z } from "zod";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { rateLimit } from "@/lib/rate-limit";
import { decideApproval } from "@/lib/workflows/approvals";
import { routeError, UUID_RE } from "@/app/api/workflows/schema";
import { serializeApprovals } from "../../helpers";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  decision: z.enum(["approve", "reject"]),
  reason: z.string().trim().max(500).optional().nullable(),
  payload: z.record(z.string(), z.unknown()).optional().nullable(),
});

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { user } = await auth();
    const { id } = await params;
    if (!UUID_RE.test(id)) return errorResponse("Approval not found", 404);
    const rl = await rateLimit(`approvals:${user.id}`, 30, 60);
    if (!rl.success) return errorResponse("Too many decisions. Wait a moment and try again.", 429);
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return errorResponse("Send decision: approve or reject.", 400);

    const outcome = await decideApproval({
      approvalId: id,
      user,
      decision: parsed.data.decision,
      reason: parsed.data.reason,
      payloadOverride: parsed.data.payload ?? null,
      request: req,
    });
    const [approval] = await serializeApprovals([outcome.approval], user);
    return successResponse({ approval, result: outcome.result ?? null, error: outcome.error ?? null });
  } catch (error) {
    return routeError(error, "POST /api/approvals/[id]/decide");
  }
}
