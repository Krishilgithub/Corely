/**
 * /api/webhooks/dropbox — the Dropbox app's webhook URI (set it in the Dropbox App Console).
 *
 * GET  ?challenge=<x>: Dropbox's verification request; the challenge is echoed as plain text (it returns
 *      nothing else and touches no data).
 * POST notification: `X-Dropbox-Signature` = hex HMAC-SHA256(DROPBOX_APP_SECRET, raw body), checked in
 *      constant time. Every Dropbox source whose account changed gets a debounced incremental sync.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { enqueueHintedSync } from "@/modules/sources/connectors/github-linear-sync-hints";
import {
  dropboxChallenge,
  dropboxNotifiedAccounts,
  mergeDropboxHints,
  verifyDropboxSignature,
  type DropboxNotification,
} from "@/modules/sources/connectors/dropbox-webhooks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 1024 * 1024;

export async function GET(request: NextRequest) {
  const challenge = dropboxChallenge(request.nextUrl.searchParams.get("challenge"));
  if (!challenge) return errorResponse("Missing challenge", 400);
  return new NextResponse(challenge, {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" },
  });
}

export async function POST(request: NextRequest) {
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return errorResponse("Payload too large", 413);
    const secret = process.env.DROPBOX_APP_SECRET?.trim();
    if (!secret) return errorResponse("Dropbox webhooks are not configured", 503);
    if (!verifyDropboxSignature(raw, request.headers.get("x-dropbox-signature"), secret)) return errorResponse("Invalid signature", 401);

    let payload: DropboxNotification;
    try {
      payload = JSON.parse(raw) as DropboxNotification;
    } catch {
      return errorResponse("Invalid JSON", 400);
    }
    const accounts = dropboxNotifiedAccounts(payload);
    if (accounts.length === 0) return successResponse({ status: "ignored" });

    const sources = await prisma.source.findMany({
      where: { type: "dropbox", OR: accounts.map(a => ({ config: { path: ["dropboxAccountId"], equals: a } })) },
      select: { id: true, workspaceId: true },
    });
    let queued = 0;
    for (const source of sources) {
      const job = await enqueueHintedSync(source, { provider: "dropbox" as const }, mergeDropboxHints, { delayMs: 15_000 });
      if (!job.deduped || job.merged) queued++;
    }
    return successResponse({ status: "ok", sources: sources.length, queued });
  } catch (error) {
    console.error("POST /api/webhooks/dropbox error:", error instanceof Error ? error.message : error);
    return errorResponse("Internal Server Error", 500);
  }
}
