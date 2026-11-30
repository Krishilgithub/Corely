/**
 * POST /api/webhooks/drive — Google Drive push notifications (CON-05).
 *
 * The Drive connector opens a changes.watch channel per source (modules/sources/connectors/
 * google-drive.ts) and stores { id, token, resourceId, expiration } in Source.syncCursor.driveChannel;
 * the token is 32 random bytes, per source. Google calls this URL with X-Goog-Channel-ID,
 * X-Goog-Channel-Token, X-Goog-Resource-ID and X-Goog-Resource-State headers and no body.
 *
 * We find the source by channel id, compare the token in constant time, check the resource id, and
 * queue a deduped `source.sync` (trigger "webhook") a little later so a burst of edits becomes one
 * incremental sync. Unknown channel, wrong token and wrong resource all answer 401 alike.
 * https://developers.google.com/drive/api/guides/push
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import { readDriveChannel, safeEqual } from "@/lib/webhooks/verify";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const DEBOUNCE_MS = 30_000;
const MAX_HEADER = 512;

export async function POST(request: NextRequest) {
  try {
    const channelId = request.headers.get("x-goog-channel-id");
    const token = request.headers.get("x-goog-channel-token");
    const resourceId = request.headers.get("x-goog-resource-id");
    const state = request.headers.get("x-goog-resource-state");
    if (!channelId || !token) return errorResponse("Missing channel headers", 400);
    if (channelId.length > MAX_HEADER || token.length > MAX_HEADER) return errorResponse("Unauthorized", 401);

    const source = await prisma.source.findFirst({
      where: { type: "google_drive", syncCursor: { path: ["driveChannel", "id"], equals: channelId } },
      select: { id: true, workspaceId: true, syncCursor: true },
    });
    const channel = source ? readDriveChannel(source.syncCursor) : null;
    const resourceMatches = !channel?.resourceId || !resourceId || safeEqual(resourceId, channel.resourceId);
    // Unknown channel, wrong token and wrong resource look the same to the caller.
    if (!source || !channel || !safeEqual(token, channel.token) || !resourceMatches) return errorResponse("Unauthorized", 401);

    // "sync" is the handshake Google sends when the channel is created.
    if (state === "sync") return successResponse({ status: "acknowledged" });

    const job = await enqueueSourceSync(source, "webhook", {
      runAt: new Date(Date.now() + DEBOUNCE_MS),
      hint: {
        provider: "google_drive",
        resourceState: state,
        messageNumber: request.headers.get("x-goog-message-number"),
      },
    });
    return successResponse({ status: "queued", deduped: job.deduped });
  } catch (error) {
    console.error("POST /api/webhooks/drive error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
