/**
 * POST /api/workflows/draft — turn a sentence into a workflow draft for the builder (workflows:manage).
 * Nothing is saved: the person reviews the draft, then saves it like any other. See lib/workflows/composer.ts.
 */
import { z } from "zod";
import { requirePermission } from "@/lib/auth-server";
import { WorkflowPermissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { rateLimit } from "@/lib/rate-limit";
import { composeWorkflow, ComposeError } from "@/lib/workflows/composer";
import { routeError } from "../schema";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  sentence: z.string().trim().min(8, "Describe the automation in a few more words.").max(1000, "Keep the description under 1,000 characters."),
  timezone: z.string().trim().max(64).optional(),
});

export async function POST(req: Request) {
  try {
    const user = await requirePermission(WorkflowPermissions.MANAGE);
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid request", 400);
    const rl = await rateLimit({ key: `workflows:draft:${user.id}`, limit: 20, windowSec: 600 });
    if (!rl.success) return errorResponse("Too many drafts in a short time. Try again in a few minutes.", 429);
    const result = await composeWorkflow({ workspaceId: user.workspaceId, userId: user.id, sentence: parsed.data.sentence, timezone: parsed.data.timezone });
    return successResponse(result);
  } catch (error) {
    if (error instanceof ComposeError) return errorResponse(error.message, error.status);
    return routeError(error, "POST /api/workflows/draft");
  }
}
