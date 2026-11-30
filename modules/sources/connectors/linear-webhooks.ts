/**
 * Linear webhooks (https://linear.app/developers/webhooks).
 *
 * Signature: header `Linear-Signature` = hex HMAC-SHA256(webhook signing secret, raw body). The body's
 * `webhookTimestamp` (ms) must be recent, so a captured delivery cannot be replayed later.
 * The secret is the OAuth app's webhook secret (LINEAR_WEBHOOK_SECRET, one for every organization
 * that installed the app) or, for a webhook an admin added by hand in one Linear workspace, the
 * per-source secret in Source.config.webhookSecret (encrypted).
 */
import { createHmac } from "node:crypto";
import { safeEqual } from "@/lib/webhooks/verify";
import { unionList } from "./github-linear-sync-hints";
import { linearDocumentId, linearIssueId, linearProjectId, linearProjectUpdateId, type LinearSyncHint } from "./linear";

/** Deliveries older (or newer) than this are refused. Linear recommends about a minute. */
export const LINEAR_WEBHOOK_TOLERANCE_MS = 5 * 60_000;

export function signLinearPayload(rawBody: string, secret: string): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

export function verifyLinearSignature(rawBody: string, header: string | null | undefined, secret: string | null | undefined): boolean {
  if (!header || !secret) return false;
  return safeEqual(header.trim().toLowerCase(), signLinearPayload(rawBody, secret));
}

export function isFreshLinearDelivery(webhookTimestamp: unknown, now = Date.now()): boolean {
  const ts = typeof webhookTimestamp === "number" ? webhookTimestamp : Number(webhookTimestamp);
  return Number.isFinite(ts) && Math.abs(now - ts) <= LINEAR_WEBHOOK_TOLERANCE_MS;
}

export function mergeLinearHints(current: unknown, next: LinearSyncHint): LinearSyncHint {
  const a = (current as Partial<LinearSyncHint> | null) ?? null;
  if (!a || a.provider !== "linear") return next;
  return {
    provider: "linear",
    issueIds: unionList(a.issueIds, next.issueIds),
    projectIds: unionList(a.projectIds, next.projectIds),
    projectUpdateIds: unionList(a.projectUpdateIds, next.projectUpdateIds),
    documentIds: unionList(a.documentIds, next.documentIds),
  };
}

export interface LinearWebhookPayload {
  action?: string;
  type?: string;
  organizationId?: string;
  webhookTimestamp?: number;
  data?: {
    id?: string;
    issueId?: string;
    projectId?: string;
    projectUpdateId?: string;
    project?: { id?: string };
    archivedAt?: string | null;
    trashed?: boolean | null;
  };
}

export interface LinearEventPlan {
  deleteExternalIds: string[];
  /** Remove documents whose external id starts with one of these (a project's updates). */
  deletePrefixes: string[];
  hint: LinearSyncHint | null;
}

export function planLinearEvent(payload: LinearWebhookPayload): LinearEventPlan | null {
  const data = payload.data;
  const id = data?.id;
  if (!id) return null;
  const removed = payload.action === "remove";
  const plan: LinearEventPlan = { deleteExternalIds: [], deletePrefixes: [], hint: null };
  const hint = (h: Omit<LinearSyncHint, "provider">): LinearSyncHint => ({ provider: "linear", ...h });

  switch (payload.type) {
    case "Issue":
      if (removed || data.trashed) plan.deleteExternalIds.push(linearIssueId(id));
      else plan.hint = hint({ issueIds: [id] });
      return plan;
    case "Comment":
      if (data.issueId) plan.hint = hint({ issueIds: [data.issueId] });
      else if (data.projectUpdateId) plan.hint = hint({ projectUpdateIds: [data.projectUpdateId] });
      else return null;
      return plan;
    case "Project":
      if (removed || data.archivedAt) {
        plan.deleteExternalIds.push(linearProjectId(id));
        plan.deletePrefixes.push(`linear-project-${id}-update-`);
      } else plan.hint = hint({ projectIds: [id] });
      return plan;
    case "ProjectUpdate": {
      const projectId = data.projectId ?? data.project?.id;
      if (removed || data.archivedAt) {
        if (projectId) plan.deleteExternalIds.push(linearProjectUpdateId(projectId, id));
        else plan.hint = hint({ projectUpdateIds: [id] }); // the sync finds and removes it
      } else plan.hint = hint({ projectUpdateIds: [id] });
      return plan;
    }
    case "Document":
      if (removed || data.archivedAt) plan.deleteExternalIds.push(linearDocumentId(id));
      else plan.hint = hint({ documentIds: [id] });
      return plan;
    default:
      return null;
  }
}
