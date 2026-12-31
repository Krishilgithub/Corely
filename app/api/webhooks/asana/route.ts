/**
 * POST /api/webhooks/asana?source=<sourceId>&project=<projectGid>&token=<one-time token>
 *
 * Asana project webhooks (modules/sources/connectors/asana-webhooks.ts):
 *  - Handshake: a request with `X-Hook-Secret` while Noviant creates the webhook. Accepted only with the
 *    one-time token stored for that source and project; the secret is stored encrypted and echoed back.
 *  - Deliveries: `X-Hook-Signature` = hex HMAC-SHA256(secret, raw body), checked in constant time.
 *    Deleted tasks are removed at once; other changes queue a hinted, debounced `source.sync`.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { deleteDocuments } from "@/modules/sources/pipeline";
import { enqueueHintedSync } from "@/modules/sources/connectors/github-linear-sync-hints";
import { asanaTaskId, type AsanaEvent } from "@/modules/sources/connectors/asana";
import {
  acceptAsanaHandshake,
  hookSecretOf,
  mergeAsanaHints,
  planAsanaWebhook,
  readAsanaHooks,
  verifyAsanaSignature,
} from "@/modules/sources/connectors/asana-webhooks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GID = /^\d{1,32}$/;

export async function POST(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const sourceId = params.get("source") ?? "";
    const projectGid = params.get("project") ?? "";
    if (!UUID.test(sourceId) || !GID.test(projectGid)) return errorResponse("Unknown webhook", 404);

    const handshake = request.headers.get("x-hook-secret");
    if (handshake) {
      const accepted = await acceptAsanaHandshake({ sourceId, projectGid, token: params.get("token"), secret: handshake });
      if (!accepted) return errorResponse("Unexpected handshake", 401);
      return new NextResponse(null, { status: 200, headers: { "X-Hook-Secret": handshake } });
    }

    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);
    const signature = request.headers.get("x-hook-signature");
    if (!signature) return errorResponse("Invalid signature", 401);

    const source = await prisma.source.findUnique({ where: { id: sourceId }, select: { id: true, workspaceId: true, type: true, config: true } });
    const secret = source?.type === "asana" ? hookSecretOf(readAsanaHooks(source.config)[projectGid]) : null;
    if (!source || !verifyAsanaSignature(raw, signature, secret)) return errorResponse("Invalid signature", 401);

    let payload: { events?: AsanaEvent[] };
    try {
      payload = JSON.parse(raw) as { events?: AsanaEvent[] };
    } catch {
      return errorResponse("Invalid JSON", 400);
    }
    const plan = planAsanaWebhook(projectGid, Array.isArray(payload.events) ? payload.events : []);
    const deleted = plan.deletedTaskGids.length
      ? await deleteDocuments({ sourceId: source.id, externalIds: plan.deletedTaskGids.map(asanaTaskId) })
      : 0;
    let queued = false;
    if (plan.hint) {
      const job = await enqueueHintedSync(source, plan.hint, mergeAsanaHints);
      queued = !job.deduped || job.merged;
    }
    return successResponse({ status: "ok", deleted, queued });
  } catch (error) {
    console.error("POST /api/webhooks/asana error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
