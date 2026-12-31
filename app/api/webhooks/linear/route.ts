/**
 * POST /api/webhooks/linear — Linear webhook deliveries (CON-05, CON-06).
 *
 * Linear signs each delivery with `Linear-Signature` (hex HMAC-SHA256 of the raw body). The secret is
 * LINEAR_WEBHOOK_SECRET (webhooks of the Noviant OAuth app, for every organization that installed it)
 * or the per-source secret in Source.config.webhookSecret (a webhook an admin added by hand). The
 * payload's organizationId selects the Noviant sources connected to that Linear workspace
 * (Source.config.linearOrgId); deliveries older than a few minutes are refused (replay).
 * `remove` actions delete documents at once; other changes queue a hinted, debounced `source.sync`.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { successResponse, errorResponse } from "@/lib/api-response";
import { deleteDocuments } from "@/modules/sources/pipeline";
import { enqueueHintedSync } from "@/modules/sources/connectors/github-linear-sync-hints";
import {
  verifyLinearSignature,
  isFreshLinearDelivery,
  planLinearEvent,
  mergeLinearHints,
  type LinearWebhookPayload,
} from "@/modules/sources/connectors/linear-webhooks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 1024 * 1024;

function sourceSecret(config: unknown): string | null {
  const enc = (config as { webhookSecret?: unknown } | null)?.webhookSecret;
  if (typeof enc !== "string") return null;
  try {
    return decrypt(enc);
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest) {
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);
    const signature = request.headers.get("linear-signature");
    if (!signature) return errorResponse("Invalid signature", 401);

    let payload: LinearWebhookPayload;
    try {
      payload = JSON.parse(raw) as LinearWebhookPayload;
    } catch {
      return errorResponse("Invalid JSON", 400);
    }
    const orgId = typeof payload.organizationId === "string" ? payload.organizationId : null;

    // Candidate sources come from the (not yet trusted) body; nothing is acted on unless a secret matches.
    const candidates = orgId
      ? await prisma.source.findMany({
          where: { type: "linear", config: { path: ["linearOrgId"], equals: orgId } },
          select: { id: true, workspaceId: true, config: true },
        })
      : [];
    const appSecret = process.env.LINEAR_WEBHOOK_SECRET?.trim();
    const appSigned = verifyLinearSignature(raw, signature, appSecret);
    const targets = appSigned ? candidates : candidates.filter(s => verifyLinearSignature(raw, signature, sourceSecret(s.config)));
    if (!appSigned && targets.length === 0) {
      if (!appSecret && candidates.every(s => !sourceSecret(s.config))) return errorResponse("Linear webhooks are not configured", 503);
      return errorResponse("Invalid signature", 401);
    }
    if (!isFreshLinearDelivery(payload.webhookTimestamp)) return errorResponse("Stale delivery", 401);

    const plan = planLinearEvent(payload);
    if (!plan) return successResponse({ status: "ignored", type: payload.type ?? null });

    let deleted = 0;
    let queued = 0;
    for (const source of targets) {
      const prefixed = plan.deletePrefixes.length
        ? (
            await prisma.document.findMany({
              where: { sourceId: source.id, OR: plan.deletePrefixes.map(p => ({ externalId: { startsWith: p } })) },
              select: { externalId: true },
            })
          ).map(d => d.externalId)
        : [];
      const ids = [...plan.deleteExternalIds, ...prefixed];
      if (ids.length) deleted += await deleteDocuments({ sourceId: source.id, externalIds: ids });
      if (plan.hint) {
        const job = await enqueueHintedSync(source, plan.hint, mergeLinearHints);
        if (!job.deduped || job.merged) queued++;
      }
    }
    return successResponse({ status: "ok", sources: targets.length, deleted, queued });
  } catch (error) {
    console.error("POST /api/webhooks/linear error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
