/**
 * GET /api/billing/usage — the workspace's plan, status and usage against the plan's limits.
 * Every member can see the plan and meters; AI spend is only included for people with
 * billing:manage or settings:manage (same rule as /api/usage).
 */
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { hasPermission, Permissions } from "@/lib/rbac";
import { canSeeSpend, getUsageSummary, readMonthlyBudget, startOfMonthUtc } from "@/lib/usage";
import { getBillingOverview } from "@/lib/billing/limits";
import { checkoutAvailability, isBillingConfigured } from "@/lib/billing/stripe";
import { billingErrorResponse } from "../helpers";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { user, workspace } = await auth();
    const includeSpend = canSeeSpend(user);
    const [overview, ai] = await Promise.all([
      getBillingOverview(workspace.id, { includeSpend }),
      includeSpend ? getUsageSummary(workspace.id, startOfMonthUtc()) : Promise.resolve(null),
    ]);

    return successResponse({
      ...overview,
      ai: ai
        ? {
            spentUsd: ai.costUsd,
            calls: ai.calls,
            planAllowanceUsd: overview.limits.aiBudgetUsd,
            /** The workspace's own cap (Settings → AI), null when none is set. */
            workspaceBudgetUsd: readMonthlyBudget(workspace.settings),
          }
        : null,
      billing: {
        configured: isBillingConfigured(),
        checkout: checkoutAvailability(),
        canManage: hasPermission(user.workspaceRole?.permissions, Permissions.BILLING_MANAGE),
      },
    });
  } catch (error) {
    const mapped = billingErrorResponse(error);
    if (mapped) return mapped;
    console.error("GET /api/billing/usage error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
