/**
 * POST /api/webhooks/drive — Google Drive push notifications (CON-05, infrastructure half).
 *
 * Google sends X-Goog-Channel-ID / X-Goog-Channel-Token / X-Goog-Resource-State headers and no body.
 * We find the source whose stored channel (Source.syncCursor.driveChannel, written when the Drive
 * connector calls changes.watch) has that id, check the token in constant time, and queue a deduped
 * `source.sync` (trigger "webhook"), delayed a little so a burst of changes becomes one sync.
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

export async function POST(request: NextRequest) {
  try {
    const channelId = request.headers.get("x-goog-channel-id");
    const token = request.headers.get("x-goog-channel-token");
    const state = request.headers.get("x-goog-resource-state");
    if (!channelId || !token) return errorResponse("Missing channel headers", 400);

    const source = await prisma.source.findFirst({
      where: { type: "google_drive", syncCursor: { path: ["driveChannel", "id"], equals: channelId } },
      select: { id: true, workspaceId: true, syncCursor: true },
    });
    const channel = source ? readDriveChannel(source.syncCursor) : null;
    // Unknown channel and wrong token look the same to the caller.
    if (!source || !channel || !safeEqual(token, channel.token)) return errorResponse("Unauthorized", 401);

    // "sync" is the handshake Google sends when the channel is created.
    if (state === "sync") return successResponse({ status: "acknowledged" });

    const job = await enqueueSourceSync(source, "webhook", {
      runAt: new Date(Date.now() + DEBOUNCE_MS),
      hint: { provider: "google_drive", resourceState: state },
    });
    return successResponse({ status: "queued", deduped: job.deduped });
  } catch (error) {
    console.error("POST /api/webhooks/drive error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
