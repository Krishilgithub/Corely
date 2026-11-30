/**
 * PATCH /api/billing/budget  { monthlyBudgetUsd: number | null }
 * Sets (or with null removes) the workspace's own monthly AI spend cap,
 * workspace.settings.llmMonthlyBudgetUsd, which /api/ask enforces through lib/usage.ts checkBudget.
 * The plan's AI allowance (lib/billing/plans.ts) applies as well; the lower of the two wins.
 * Needs billing:manage or settings:manage.
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { hasAnyPermission, Permissions } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { readMonthlyBudget } from "@/lib/usage";
import { billingErrorResponse } from "../helpers";

export const dynamic = "force-dynamic";

const schema = z.object({
  monthlyBudgetUsd: z
    .number()
    .positive("Enter an amount above $0, or remove the budget")
    .max(1_000_000, "That budget is too large")
    .nullable(),
});

export async function PATCH(request: NextRequest) {
  try {
    const { user, workspace } = await auth();
    if (!hasAnyPermission(user.workspaceRole?.permissions, [Permissions.BILLING_MANAGE, Permissions.SETTINGS_MANAGE])) {
      return errorResponse("Only people who manage billing or workspace settings can change the AI budget.", 403);
    }
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message || "Invalid budget", 400);
    const value = parsed.data.monthlyBudgetUsd === null ? null : Math.round(parsed.data.monthlyBudgetUsd * 100) / 100;

    // One atomic jsonb update, so it can't overwrite other settings saved at the same moment.
    if (value === null) {
      await prisma.$executeRaw(Prisma.sql`
        UPDATE workspaces SET settings = settings - 'llmMonthlyBudgetUsd', updated_at = now() WHERE id = ${workspace.id}::uuid`);
    } else {
      await prisma.$executeRaw(Prisma.sql`
        UPDATE workspaces SET settings = jsonb_set(settings, '{llmMonthlyBudgetUsd}', to_jsonb(${value}::numeric)), updated_at = now()
         WHERE id = ${workspace.id}::uuid`);
    }

    const previous = readMonthlyBudget(workspace.settings);
    await logAudit({
      workspaceId: workspace.id,
      userId: user.id,
      action: "billing.ai_budget_update",
      details: `Monthly AI budget ${previous === null ? "none" : `$${previous}`} → ${value === null ? "none" : `$${value}`}`,
      targetType: "workspace",
      targetId: workspace.id,
      metadata: { from: previous, to: value },
      request,
    });
    return successResponse({ monthlyBudgetUsd: value });
  } catch (error) {
    const mapped = billingErrorResponse(error);
    if (mapped) return mapped;
    console.error("PATCH /api/billing/budget error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
