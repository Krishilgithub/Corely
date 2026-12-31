/**
 * WhatsApp Business webhooks (https://developers.facebook.com/docs/graph-api/webhooks/getting-started).
 *
 *  - Verification (GET): Meta calls the callback URL with hub.mode=subscribe, hub.verify_token and
 *    hub.challenge; we answer with the challenge only when the token matches. Each source has its own
 *    random verify token (Source.config.verifyToken, encrypted) for its own callback URL
 *    (/api/webhooks/whatsapp/<sourceId>); the app-level URL (/api/webhooks/whatsapp) uses
 *    WHATSAPP_WEBHOOK_VERIFY_TOKEN.
 *  - Deliveries (POST): `X-Hub-Signature-256: sha256=<hex HMAC-SHA256(app secret, raw body)>`. The app
 *    secret is the source's own (manual connect: the customer's Meta app) or WHATSAPP_APP_SECRET
 *    (Noviant's Meta app, Embedded Signup).
 *
 * Messages are appended to the source's inbox (Source.syncCursor.inbox) in ONE atomic UPDATE, so
 * concurrent deliveries never overwrite each other, then a debounced `source.sync` turns them into
 * documents. Nothing is lost if a sync is already running: the sync re-checks its inbox at the end.
 */
import { createHmac } from "node:crypto";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { safeEqual } from "@/lib/webhooks/verify";
import { enqueueSourceSync } from "@/lib/jobs/source-sync";
import type { WaInboxMessage } from "./whatsapp-messages";

/** More waiting messages than this means syncs are failing: refuse (Meta retries for days) rather than grow forever. */
export const WHATSAPP_INBOX_CAP = 5000;
/** Webhook bursts collapse into one sync this long after the first message. */
export const WHATSAPP_SYNC_DELAY_MS = 10_000;

export function signWhatsappPayload(rawBody: string, appSecret: string): string {
  return `sha256=${createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
}

export function verifyWhatsappSignature(rawBody: string, header: string | null | undefined, appSecret: string | null | undefined): boolean {
  if (!header || !appSecret) return false;
  return safeEqual(header.trim().toLowerCase(), signWhatsappPayload(rawBody, appSecret));
}

/** The challenge to echo when the verify token matches; null otherwise. */
export function verifyWhatsappWebhookChallenge(params: URLSearchParams, expectedToken: string | null | undefined): string | null {
  const mode = params.get("hub.mode");
  const token = params.get("hub.verify_token");
  const challenge = params.get("hub.challenge");
  if (mode !== "subscribe" || !expectedToken || !challenge || !/^[\w.-]{1,256}$/.test(challenge)) return null;
  return safeEqual(token, expectedToken) ? challenge : null;
}

function decryptOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    return decrypt(value);
  } catch {
    return null;
  }
}

export interface WhatsappSourceConfig {
  phoneNumberId?: string;
  wabaId?: string;
  displayPhoneNumber?: string | null;
  verifiedName?: string | null;
  connection?: "manual" | "embedded";
  /** Encrypted Meta app secret (manual connect). */
  appSecret?: string;
  /** Encrypted per-source webhook verify token. */
  verifyToken?: string;
  timezone?: string;
  webhook?: { status: "subscribed" | "app_level" | "manual"; error?: string | null; checkedAt?: string };
}

export function whatsappConfig(config: unknown): WhatsappSourceConfig {
  return (config && typeof config === "object" ? config : {}) as WhatsappSourceConfig;
}

/** The secret that signs this source's deliveries: its own app secret, else Noviant's app secret. */
export function whatsappAppSecretFor(config: unknown): string | null {
  return decryptOrNull(whatsappConfig(config).appSecret) ?? (process.env.WHATSAPP_APP_SECRET?.trim() || null);
}

export function whatsappVerifyTokenFor(config: unknown): string | null {
  return decryptOrNull(whatsappConfig(config).verifyToken);
}

export function readWhatsappInbox(syncCursor: unknown): WaInboxMessage[] {
  const inbox = (syncCursor as { inbox?: unknown } | null)?.inbox;
  return Array.isArray(inbox) ? (inbox.filter(m => m && typeof m === "object" && typeof (m as WaInboxMessage).id === "string") as WaInboxMessage[]) : [];
}

/** Append messages atomically. "full" when the inbox is at its cap, "missing" when the source is gone. */
export async function appendToWhatsappInbox(sourceId: string, messages: WaInboxMessage[]): Promise<"ok" | "full" | "missing"> {
  if (messages.length === 0) return "ok";
  const updated = await prisma.$executeRaw`
    UPDATE sources
       SET sync_cursor = jsonb_set(
             CASE WHEN jsonb_typeof(sync_cursor) = 'object' THEN sync_cursor ELSE '{}'::jsonb END,
             '{inbox}',
             COALESCE(CASE WHEN jsonb_typeof(sync_cursor -> 'inbox') = 'array' THEN sync_cursor -> 'inbox' END, '[]'::jsonb) || ${JSON.stringify(messages)}::jsonb)
     WHERE id = ${sourceId}::uuid
       AND type = 'whatsapp'
       AND COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(sync_cursor -> 'inbox') = 'array' THEN sync_cursor -> 'inbox' END), 0) < ${WHATSAPP_INBOX_CAP}`;
  if (updated > 0) return "ok";
  const exists = await prisma.source.findFirst({ where: { id: sourceId, type: "whatsapp" }, select: { id: true } });
  return exists ? "full" : "missing";
}

/** Remove processed messages (by id) atomically; messages that arrived meanwhile stay. */
export async function removeFromWhatsappInbox(sourceId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await prisma.$executeRaw`
    UPDATE sources
       SET sync_cursor = jsonb_set(
             CASE WHEN jsonb_typeof(sync_cursor) = 'object' THEN sync_cursor ELSE '{}'::jsonb END,
             '{inbox}',
             COALESCE((SELECT jsonb_agg(e)
                         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(sync_cursor -> 'inbox') = 'array' THEN sync_cursor -> 'inbox' ELSE '[]'::jsonb END) e
                        WHERE NOT ((e ->> 'id') = ANY(${ids}::text[]))), '[]'::jsonb))
     WHERE id = ${sourceId}::uuid`;
}

/** Store a delivery's messages for one source and queue the sync that indexes them. */
export async function ingestWhatsappMessages(source: { id: string; workspaceId: string }, messages: WaInboxMessage[]): Promise<"ok" | "full" | "missing"> {
  const result = await appendToWhatsappInbox(source.id, messages);
  if (result === "ok" && messages.length > 0) {
    await enqueueSourceSync(source, "webhook", { runAt: new Date(Date.now() + WHATSAPP_SYNC_DELAY_MS) });
  }
  return result;
}
