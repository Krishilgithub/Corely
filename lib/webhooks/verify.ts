import { createHmac, timingSafeEqual } from "node:crypto";

/** Constant-time string comparison (false for different lengths or missing values). */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Notion webhook signature: header `X-Notion-Signature: sha256=<hex>` where hex is
 * HMAC-SHA256(verification_token, raw request body). https://developers.notion.com/reference/webhooks
 */
export function verifyNotionSignature(rawBody: string, signatureHeader: string | null, verificationToken: string): boolean {
  if (!signatureHeader || !verificationToken) return false;
  const expected = `sha256=${createHmac("sha256", verificationToken).update(rawBody).digest("hex")}`;
  return safeEqual(signatureHeader.trim(), expected);
}

/**
 * What a Drive connector stores in Source.syncCursor.driveChannel when it calls changes.watch
 * (Wave 2). The webhook matches X-Goog-Channel-ID to `id` and X-Goog-Channel-Token to `token`.
 */
export interface DriveChannel {
  id: string;
  token: string;
  resourceId?: string;
  /** ms since epoch, as Google returns it. */
  expiration?: number | string;
}

export function readDriveChannel(syncCursor: unknown): DriveChannel | null {
  const channel = (syncCursor as { driveChannel?: unknown } | null)?.driveChannel as Partial<DriveChannel> | undefined;
  if (!channel || typeof channel.id !== "string" || typeof channel.token !== "string" || !channel.token) return null;
  return channel as DriveChannel;
}
