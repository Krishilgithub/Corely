/**
 * POST /api/webhooks/microsoft — Microsoft Graph change notifications and lifecycle notifications for
 * the Microsoft 365 sources (CON-05). Subscriptions are created by the connectors
 * (modules/sources/connectors/microsoft-subscriptions.ts) with this URL as both notificationUrl and
 * lifecycleNotificationUrl.
 *
 *  - Validation handshake: Graph POSTs `?validationToken=<token>` when a subscription is created; we
 *    answer 200 text/plain with the token, unchanged, within 10 s.
 *  - Notifications: { value: [{ subscriptionId, clientState, resource, changeType, lifecycleEvent? }] }.
 *    The source is found by subscription id; the clientState must equal the source's own secret
 *    (constant-time, verifyGraphWebhookClientState). Anything else is dropped; if nothing verifies we
 *    answer 401.
 *  - Change notifications queue a debounced, deduped `source.sync` (trigger "webhook") with the
 *    resources as a hint (Teams also keeps them on the cursor). Lifecycle `reauthorizationRequired` /
 *    `subscriptionRemoved` queue the renewal job now; `missed` queues a sync.
 * Graph expects 202 within 3 seconds; all work happens in the queued jobs.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { MICROSOFT_SOURCE_TYPES } from "@/modules/sources/connectors/microsoft-graph";
import {
  parseNotifications,
  rememberPendingResources,
  requestSubscriptionRenewal,
  verifyGraphWebhookClientState,
} from "@/modules/sources/connectors/microsoft-subscriptions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_VALIDATION_TOKEN = 2048;
const DEBOUNCE_MS = 20_000;

export async function POST(request: NextRequest) {
  try {
    const validationToken = request.nextUrl.searchParams.get("validationToken");
    if (validationToken !== null) {
      // Echo exactly what Graph sent, as plain text (never rendered as HTML).
      if (!validationToken || validationToken.length > MAX_VALIDATION_TOKEN) return errorResponse("Invalid validation token", 400);
      return new NextResponse(validationToken, {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" },
      });
    }

    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return errorResponse("Invalid JSON", 400);
    }
    const notifications = parseNotifications(body);
    if (!notifications.length) return errorResponse("No notifications", 400);

    // Candidate sources come from the (not yet trusted) subscription ids; nothing is acted on unless
    // the clientState matches that source's secret.
    const ids = [...new Set(notifications.map(n => n.subscriptionId))].slice(0, 100);
    const sources = new Map<string, { id: string; workspaceId: string; type: string; config: unknown }>();
    for (const subscriptionId of ids) {
      const source = await prisma.source.findFirst({
        where: { type: { in: MICROSOFT_SOURCE_TYPES }, syncCursor: { path: ["graphSubscriptionIds"], array_contains: [subscriptionId] } },
        select: { id: true, workspaceId: true, type: true, config: true },
      });
      if (source) sources.set(subscriptionId, source);
    }

    const perSource = new Map<string, { source: { id: string; workspaceId: string; type: string }; resources: Set<string>; renew: boolean; sync: boolean }>();
    let accepted = 0;
    for (const n of notifications) {
      const source = sources.get(n.subscriptionId);
      if (!source || !verifyGraphWebhookClientState(source.config, n.clientState)) continue;
      accepted++;
      const entry = perSource.get(source.id) ?? { source, resources: new Set<string>(), renew: false, sync: false };
      if (n.lifecycleEvent === "reauthorizationRequired" || n.lifecycleEvent === "subscriptionRemoved") entry.renew = true;
      else entry.sync = true; // change notification, or lifecycle "missed"
      if (n.resource && entry.resources.size < 100) entry.resources.add(n.resource);
      perSource.set(source.id, entry);
    }
    if (!accepted) return errorResponse("Unauthorized", 401);

    for (const { source, resources, renew, sync } of perSource.values()) {
      if (renew) await requestSubscriptionRenewal(source);
      if (!sync) continue;
      if (source.type === "microsoft_teams") await rememberPendingResources(source.id, [...resources]);
      await enqueueSourceSync(source, "webhook", {
        runAt: new Date(Date.now() + DEBOUNCE_MS),
        hint: { provider: "microsoft", resources: [...resources].slice(0, 50) },
      });
    }
    return successResponse({ accepted }, 202);
  } catch (error) {
    console.error("POST /api/webhooks/microsoft error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
