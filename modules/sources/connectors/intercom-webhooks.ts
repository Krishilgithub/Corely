/**
 * Intercom webhooks (https://developers.intercom.com/docs/webhooks/).
 *
 * Topics are chosen on the Noviant app in the Intercom Developer Hub and delivered for every workspace
 * that installed it, to one URL (/api/webhooks/intercom). Each delivery is signed with the app's
 * client secret: `X-Hub-Signature: sha1=<hex HMAC-SHA1(client secret, raw body)>`. The body's
 * `app_id` is the workspace, matched to Source.config.intercomAppId.
 */
import { createHmac } from "node:crypto";
import { safeEqual } from "@/lib/webhooks/verify";
import { unionList } from "./github-linear-sync-hints";

export function signIntercomPayload(rawBody: string, secret: string): string {
  return `sha1=${createHmac("sha1", secret).update(rawBody).digest("hex")}`;
}

export function verifyIntercomSignature(rawBody: string, header: string | null | undefined, secret: string | null | undefined): boolean {
  if (!header || !secret) return false;
  return safeEqual(header.trim().toLowerCase(), signIntercomPayload(rawBody, secret));
}

export interface IntercomSyncHint {
  provider: "intercom";
  conversationIds?: string[];
}

export function readIntercomHint(value: unknown): IntercomSyncHint | null {
  const v = value as Partial<IntercomSyncHint> | null;
  return v && v.provider === "intercom" ? (v as IntercomSyncHint) : null;
}

export function mergeIntercomHints(current: unknown, next: IntercomSyncHint): IntercomSyncHint {
  const a = readIntercomHint(current);
  if (!a) return next;
  return { provider: "intercom", conversationIds: unionList(a.conversationIds, next.conversationIds) };
}

export interface IntercomWebhookPayload {
  type?: string;
  topic?: string;
  app_id?: string;
  data?: { item?: { type?: string; id?: string | number; conversation_id?: string | number } };
}

export interface IntercomEventPlan {
  deleteConversationIds: string[];
  hint: IntercomSyncHint | null;
}

const ID_RE = /^[\w-]{1,64}$/;

export function planIntercomEvent(payload: IntercomWebhookPayload): IntercomEventPlan | null {
  const topic = payload.topic ?? "";
  const item = payload.data?.item;
  const rawId = item?.conversation_id ?? (item?.type === "conversation" || topic.startsWith("conversation.") ? item?.id : undefined);
  const id = rawId !== undefined && rawId !== null ? String(rawId) : "";
  if (!topic.startsWith("conversation") || !ID_RE.test(id)) return null;
  if (topic === "conversation.deleted") return { deleteConversationIds: [id], hint: null };
  return { deleteConversationIds: [], hint: { provider: "intercom", conversationIds: [id] } };
}
