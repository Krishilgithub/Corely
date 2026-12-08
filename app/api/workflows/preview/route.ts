/**
 * POST /api/workflows/preview — show what a workflow (saved or not) would do, without doing it
 * (workflows:manage). Read-only steps run as the caller; everything else is rendered and never called.
 * Nothing is stored. See lib/workflows/preview.ts.
 */
import { z } from "zod";
import { requirePermission } from "@/lib/auth-server";
import { WorkflowPermissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { rateLimit } from "@/lib/rate-limit";
import { toActor } from "@/lib/actions/actor";
import { definitionSchema, triggerSchema } from "@/lib/workflows/definition";
import { checkSteps } from "@/lib/workflows/save";
import { previewWorkflow } from "@/lib/workflows/preview";
import { routeError } from "../schema";

export const dynamic = "force-dynamic";
/** Ask and summarise steps call Claude; give a few of them room. */
export const maxDuration = 120;

const bodySchema = z.object({
  title: z.string().trim().max(120).default("Preview"),
  trigger: triggerSchema.default({ type: "manual" }),
  definition: definitionSchema,
});

export async function POST(req: Request) {
  try {
    const user = await requirePermission(WorkflowPermissions.MANAGE);
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid workflow", 400);
    if (parsed.data.definition.steps.length === 0) return errorResponse("Add a step to preview.", 400);
    checkSteps(parsed.data.definition);
    const rl = await rateLimit({ key: `workflows:preview:${user.id}`, limit: 10, windowSec: 600 });
    if (!rl.success) return errorResponse("Too many previews in a short time. Try again in a few minutes.", 429);
    const result = await previewWorkflow({ actor: toActor(user), title: parsed.data.title || "Preview", trigger: parsed.data.trigger, definition: parsed.data.definition });
    return successResponse(result);
  } catch (error) {
    return routeError(error, "POST /api/workflows/preview");
  }
}
