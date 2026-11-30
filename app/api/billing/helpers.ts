import { errorResponse } from "@/lib/api-response";
import { BillingNotConfiguredError } from "@/lib/billing/stripe";
import { LimitExceededError } from "@/lib/billing/limits";

/** Maps the errors billing routes share to responses. Returns null for anything else. */
export function billingErrorResponse(error: unknown) {
  if (error instanceof BillingNotConfiguredError) return errorResponse(error.message, 503);
  if (error instanceof LimitExceededError) return errorResponse(error.message, 402);
  if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") {
    return errorResponse("Only people who manage billing can do this.", 403);
  }
  if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) {
    return errorResponse("Unauthorized", 401);
  }
  return null;
}

/** Stripe's own error messages can mention ids and parameters; log the type, show something plain. */
export function logStripeError(where: string, error: unknown) {
  const e = error as { type?: string; code?: string; message?: string } | null;
  console.error(`[billing] ${where} failed:`, e?.type ?? (error instanceof Error ? error.name : "error"), e?.code ?? "");
}
