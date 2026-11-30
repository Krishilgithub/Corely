/**
 * POST /api/billing/portal → { url } of a Stripe Customer Portal session, where people with
 * billing:manage change plan or seats, update the card, cancel and download invoices.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { appUrl } from "@/lib/app-url";
import { logAudit } from "@/lib/audit";
import { BILLING_NOT_CONFIGURED_MESSAGE, getStripe, isBillingConfigured } from "@/lib/billing/stripe";
import { billingErrorResponse, logStripeError } from "../helpers";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.BILLING_MANAGE);
    if (!isBillingConfigured()) return errorResponse(BILLING_NOT_CONFIGURED_MESSAGE, 503);

    const workspace = await prisma.workspace.findUniqueOrThrow({
      where: { id: user.workspaceId },
      select: { id: true, stripeCustomerId: true },
    });
    if (!workspace.stripeCustomerId) {
      return errorResponse("This workspace has no billing account yet. Choose a plan first.", 409);
    }

    const session = await getStripe().billingPortal.sessions.create({
      customer: workspace.stripeCustomerId,
      return_url: appUrl("/dashboard/settings/billing"),
      ...(process.env.STRIPE_PORTAL_CONFIGURATION_ID ? { configuration: process.env.STRIPE_PORTAL_CONFIGURATION_ID } : {}),
    });

    await logAudit({
      workspaceId: workspace.id,
      userId: user.id,
      action: "billing.portal_open",
      details: "Opened the Stripe billing portal",
      targetType: "workspace",
      targetId: workspace.id,
      request,
    });
    return successResponse({ url: session.url });
  } catch (error) {
    const mapped = billingErrorResponse(error);
    if (mapped) return mapped;
    logStripeError("portal", error);
    return errorResponse("Couldn't open billing. Try again in a moment.", 502);
  }
}
