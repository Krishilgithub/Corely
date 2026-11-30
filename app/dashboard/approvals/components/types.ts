/** An approval as /api/approvals returns it (app/api/workflows/schema.ts serializeApproval). */
export interface ApprovalItem {
  id: string;
  kind: "workflow" | "ask";
  runId: string | null;
  stepId: string | null;
  chatMessageId: string | null;
  actionType: string;
  actionLabel: string;
  provider: string;
  summary: string;
  payload: Record<string, unknown>;
  status: "pending" | "approved" | "rejected" | "expired" | "executed" | "failed";
  reason: string | null;
  result: Record<string, unknown>;
  requestedById: string | null;
  requestedByName: string | null;
  decidedById: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  workflowId: string | null;
  workflowTitle: string | null;
  canDecide: boolean;
}

export const APPROVAL_STATUS_LABEL: Record<ApprovalItem["status"], string> = {
  pending: "Waiting",
  approved: "Approved",
  rejected: "Rejected",
  expired: "Expired",
  executed: "Done",
  failed: "Failed",
};

export const APPROVAL_STATUS_TONE: Record<ApprovalItem["status"], "success" | "warning" | "error" | "neutral" | "info"> = {
  pending: "warning",
  approved: "info",
  rejected: "neutral",
  expired: "neutral",
  executed: "success",
  failed: "error",
};
