/**
 * POST /api/webhooks/hubspot — HubSpot app webhook deliveries (CON-05, CON-06, CON-19).
 *
 * Verified with X-HubSpot-Signature-v3 (HMAC-SHA256 with the app's client secret over method, URL,
 * raw body and X-HubSpot-Request-Timestamp; deliveries older than five minutes are refused), see
 * verifyHubSpotSignature in modules/sources/connectors/hubspot-webhooks.ts. Each event's portalId
 * selects the Noviant sources connected to that portal (Source.config.hubspotPortalId). Deletions remove
 * documents at once; other changes queue a hinted, debounced `source.sync`. Answers fast: no HubSpot
 * API calls happen here.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { successResponse, errorResponse } from "@/lib/api-response";
import { deleteDocuments } from "@/modules/sources/pipeline";
import { enqueueHintedSync } from "@/modules/sources/connectors/github-linear-sync-hints";
import {
  mergeHubSpotHints,
  planHubSpotEvents,
  verifyHubSpotSignature,
  type HubSpotWebhookEvent,
} from "@/modules/sources/connectors/hubspot-webhooks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 1024 * 1024;

export async function POST(request: NextRequest) {
  try {
    const secret = process.env.HUBSPOT_CLIENT_SECRET?.trim();
    if (!secret) return errorResponse("HubSpot webhooks are not configured", 503);

    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);

    // HubSpot signs the URL it called; behind a proxy the request URL may differ from the public one.
    const url = new URL(request.url);
    const signed = verifyHubSpotSignature({
      method: "POST",
      uris: [request.url, appUrl(`${url.pathname}${url.search}`)],
      body: raw,
      timestamp: request.headers.get("x-hubspot-request-timestamp"),
      signature: request.headers.get("x-hubspot-signature-v3"),
      secret,
    });
    if (!signed) return errorResponse("Invalid signature", 401);

    let events: HubSpotWebhookEvent[];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return errorResponse("Expected an array of events", 400);
      events = parsed.slice(0, 1000) as HubSpotWebhookEvent[];
    } catch {
      return errorResponse("Invalid JSON", 400);
    }

    const plans = planHubSpotEvents(events);
    let deleted = 0;
    let queued = 0;
    let sources = 0;
    for (const [portalId, plan] of plans) {
      const targets = await prisma.source.findMany({
        where: { type: "hubspot", config: { path: ["hubspotPortalId"], equals: portalId } },
        select: { id: true, workspaceId: true },
      });
      sources += targets.length;
      for (const source of targets) {
        if (plan.deleteExternalIds.length) deleted += await deleteDocuments({ sourceId: source.id, externalIds: plan.deleteExternalIds });
        if (plan.hint) {
          const job = await enqueueHintedSync(source, plan.hint, mergeHubSpotHints);
          if (!job.deduped || job.merged) queued++;
        }
      }
    }
    return successResponse({ status: "ok", events: events.length, sources, deleted, queued });
  } catch (error) {
    console.error("POST /api/webhooks/hubspot error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
