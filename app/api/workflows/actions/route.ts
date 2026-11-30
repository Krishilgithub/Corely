/**
 * GET /api/workflows/actions — every step type the builder can use: label, input JSON schema, whether
 * it needs approval by default, and whether its tool is connected for the caller ("Connect Slack first").
 */
import { requirePermission } from "@/lib/auth-server";
import { WorkflowPermissions } from "@/lib/rbac";
import { successResponse } from "@/lib/api-response";
import { describeActions } from "@/lib/actions/registry";
import { WORKFLOW_EVENTS } from "@/lib/workflows/definition";
import { CONDITION_LABELS } from "@/lib/workflows/template";
import { routeError } from "../schema";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requirePermission(WorkflowPermissions.READ);
    const actions = await describeActions(user.workspaceId, user.id);
    return successResponse({ actions, events: WORKFLOW_EVENTS, operators: CONDITION_LABELS });
  } catch (error) {
    return routeError(error, "GET /api/workflows/actions");
  }
}
