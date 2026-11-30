/**
 * Dropbox webhooks (https://www.dropbox.com/developers/reference/webhooks).
 *
 * One webhook URI per Dropbox app, set in the App Console. Dropbox first sends GET ?challenge=<x> and
 * expects the challenge echoed back as plain text. Notifications are POSTs listing the account ids whose
 * files changed, signed with `X-Dropbox-Signature` = hex HMAC-SHA256(app secret, raw body). They carry no
 * file details: each matching source gets a debounced incremental sync (list_folder/continue).
 */
import { createHmac } from "node:crypto";
import { safeEqual } from "@/lib/webhooks/verify";
import type { DropboxSyncHint } from "./dropbox";

export function signDropboxPayload(rawBody: string, appSecret: string): string {
  return createHmac("sha256", appSecret).update(rawBody).digest("hex");
}

/** X-Dropbox-Signature check, constant time. */
export function verifyDropboxSignature(rawBody: string, header: string | null | undefined, appSecret: string | null | undefined): boolean {
  if (!header || !appSecret) return false;
  return safeEqual(header.trim().toLowerCase(), signDropboxPayload(rawBody, appSecret));
}

/** The challenge to echo: Dropbox sends a short random token; anything else is refused (no reflection). */
export function dropboxChallenge(value: string | null): string | null {
  return value && /^[A-Za-z0-9_-]{1,256}$/.test(value) ? value : null;
}

export interface DropboxNotification {
  list_folder?: { accounts?: unknown[] };
  delta?: { users?: unknown[] };
}

/** Account ids named by a notification (list_folder.accounts; delta.users are legacy numeric ids). */
export function dropboxNotifiedAccounts(payload: DropboxNotification): string[] {
  const ids = (payload.list_folder?.accounts ?? []).filter((a): a is string => typeof a === "string" && a.length <= 100);
  return [...new Set(ids)].slice(0, 1000);
}

export function mergeDropboxHints(_current: unknown, next: DropboxSyncHint): DropboxSyncHint {
  return next;
}

/**
 * Scopes the Dropbox app must enable (Permissions tab) and that connect asks for: who connected, file
 * listing + content, and sharing info for ACLs (folder/file members, shared links).
 */
export const DROPBOX_SCOPES = ["account_info.read", "files.metadata.read", "files.content.read", "sharing.read"];
