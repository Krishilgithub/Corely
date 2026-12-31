/**
 * WhatsApp message normalisation and grouping (pure functions, no I/O).
 *
 * The Cloud API has no history endpoint: Noviant only sees messages from webhooks (incoming messages,
 * and echoes of messages sent from the WhatsApp Business app when coexistence is on) and the ones it
 * sends itself. Each message is stored once in the source's inbox (Source.syncCursor.inbox) and then
 * written into a document per contact per day, one chunk per message with the message's own time.
 */
import type { ChunkInput } from "@/modules/sources/pipeline";
import { splitText } from "./zendesk-intercom-common";

/** One message waiting in Source.syncCursor.inbox. */
export interface WaInboxMessage {
  /** WhatsApp message id (wamid…). */
  id: string;
  phoneNumberId: string;
  direction: "in" | "out";
  /** The customer's WhatsApp id (phone number, digits only). */
  contactWaId: string;
  contactName?: string | null;
  /** Unix seconds. */
  timestamp: number;
  type: string;
  text: string;
  /** A document attachment to download and read during the sync. */
  media?: { id: string; mimeType?: string | null; filename?: string | null } | null;
  /** Who sent an outgoing message ("Ana via Noviant"). */
  authorName?: string | null;
}

const MAX_TEXT = 8000;

interface RawMessage {
  id?: string;
  from?: string;
  to?: string;
  timestamp?: string | number;
  type?: string;
  text?: { body?: string };
  image?: { id?: string; caption?: string; mime_type?: string };
  video?: { id?: string; caption?: string };
  audio?: { id?: string; voice?: boolean };
  sticker?: { id?: string };
  document?: { id?: string; caption?: string; filename?: string; mime_type?: string };
  location?: { latitude?: number; longitude?: number; name?: string; address?: string };
  contacts?: Array<{ name?: { formatted_name?: string }; phones?: Array<{ phone?: string }> }>;
  interactive?: { type?: string; button_reply?: { title?: string }; list_reply?: { title?: string; description?: string }; nfm_reply?: { body?: string } };
  button?: { text?: string };
  reaction?: { emoji?: string };
  order?: { product_items?: unknown[] };
  template?: { name?: string };
}

const clip = (s: string) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s);

/** Readable text for any message type (media becomes a labelled placeholder plus its caption). */
export function whatsappMessageText(m: RawMessage): { text: string; media: WaInboxMessage["media"] } {
  const t = m.type ?? "unknown";
  const withCaption = (label: string, caption?: string) => [label, caption?.trim()].filter(Boolean).join(" ");
  switch (t) {
    case "text":
      return { text: clip(m.text?.body?.trim() ?? ""), media: null };
    case "image":
      return { text: withCaption("[Image]", m.image?.caption), media: null };
    case "video":
      return { text: withCaption("[Video]", m.video?.caption), media: null };
    case "audio":
      return { text: m.audio?.voice ? "[Voice message]" : "[Audio]", media: null };
    case "sticker":
      return { text: "[Sticker]", media: null };
    case "document":
      return {
        text: withCaption(`[Document: ${m.document?.filename?.trim() || "file"}]`, m.document?.caption),
        media: m.document?.id ? { id: String(m.document.id), mimeType: m.document.mime_type ?? null, filename: m.document.filename ?? null } : null,
      };
    case "location": {
      const l = m.location ?? {};
      return { text: `[Location] ${[l.name, l.address].filter(Boolean).join(", ")}${l.latitude !== undefined ? ` (${l.latitude}, ${l.longitude})` : ""}`.trim(), media: null };
    }
    case "contacts":
      return {
        text: `[Contact card] ${(m.contacts ?? []).map(c => [c.name?.formatted_name, ...(c.phones ?? []).map(p => p.phone)].filter(Boolean).join(" ")).join("; ")}`.trim(),
        media: null,
      };
    case "interactive": {
      const i = m.interactive ?? {};
      const answer = i.button_reply?.title ?? [i.list_reply?.title, i.list_reply?.description].filter(Boolean).join(" — ") ?? "";
      return { text: clip(answer || i.nfm_reply?.body || "[Interactive reply]"), media: null };
    }
    case "button":
      return { text: clip(m.button?.text ?? "[Button reply]"), media: null };
    case "reaction":
      return { text: `[Reacted ${m.reaction?.emoji ?? ""}]`.replace(" ]", "]"), media: null };
    case "order":
      return { text: `[Order with ${(m.order?.product_items ?? []).length} item(s)]`, media: null };
    case "template":
      return { text: `[Template message ${m.template?.name ?? ""}]`.replace(" ]", "]"), media: null };
    default:
      return { text: `[${t} message]`, media: null };
  }
}

const digits = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).replace(/\D/g, "") : "");

interface WebhookPayload {
  object?: string;
  entry?: Array<{
    id?: string;
    changes?: Array<{
      field?: string;
      value?: {
        metadata?: { phone_number_id?: string; display_phone_number?: string };
        contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>;
        messages?: RawMessage[];
        message_echoes?: RawMessage[];
      };
    }>;
  }>;
}

/** Messages in a webhook delivery, keyed by the business phone number id they belong to. */
export function parseWhatsappWebhook(payload: unknown): Map<string, WaInboxMessage[]> {
  const out = new Map<string, WaInboxMessage[]>();
  const p = payload as WebhookPayload;
  if (p?.object !== "whatsapp_business_account") return out;
  for (const entry of p.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      const phoneNumberId = digits(value?.metadata?.phone_number_id);
      if (!value || !phoneNumberId) continue;
      const names = new Map((value.contacts ?? []).map(c => [digits(c.wa_id), c.profile?.name?.trim() || null]));
      const push = (m: RawMessage, direction: "in" | "out") => {
        const contactWaId = digits(direction === "in" ? m.from : m.to);
        const ts = Number(m.timestamp);
        if (!m.id || !contactWaId || !Number.isFinite(ts)) return;
        const { text, media } = whatsappMessageText(m);
        const list = out.get(phoneNumberId) ?? [];
        list.push({
          id: String(m.id).slice(0, 200),
          phoneNumberId,
          direction,
          contactWaId,
          contactName: names.get(contactWaId) ?? null,
          timestamp: Math.floor(ts),
          type: m.type ?? "unknown",
          text,
          media,
        });
        out.set(phoneNumberId, list);
      };
      if (change.field === "messages") for (const m of value.messages ?? []) push(m, "in");
      if (change.field === "smb_message_echoes") for (const m of value.message_echoes ?? []) push(m, "out");
    }
  }
  return out;
}

// ── Days, groups and chunks ──────────────────────────────────────────────────

export function safeTimeZone(tz: unknown): string {
  if (typeof tz !== "string" || !tz) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

/** "2026-11-30" in the source's time zone. */
export function whatsappDay(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

export function whatsappClock(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

export const whatsappChatId = (phoneNumberId: string, waId: string, day: string) => `whatsapp-${phoneNumberId}-${waId}-${day}`;

export interface WaGroup {
  externalId: string;
  phoneNumberId: string;
  contactWaId: string;
  contactName: string | null;
  day: string;
  messages: WaInboxMessage[];
}

/** Group by business number + contact + day; duplicates (webhook retries) collapse to one message. */
export function groupWhatsappMessages(messages: WaInboxMessage[], timeZone: string): WaGroup[] {
  const groups = new Map<string, WaGroup>();
  for (const m of messages) {
    const day = whatsappDay(new Date(m.timestamp * 1000), timeZone);
    const externalId = whatsappChatId(m.phoneNumberId, m.contactWaId, day);
    const g = groups.get(externalId) ?? { externalId, phoneNumberId: m.phoneNumberId, contactWaId: m.contactWaId, contactName: null, day, messages: [] };
    if (m.contactName) g.contactName = m.contactName;
    const dup = g.messages.findIndex(x => x.id === m.id);
    if (dup >= 0) g.messages[dup] = { ...g.messages[dup], ...m };
    else g.messages.push(m);
    groups.set(externalId, g);
  }
  for (const g of groups.values()) g.messages.sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
  return [...groups.values()];
}

export function contactLabel(name: string | null | undefined, waId: string): string {
  return name ? `${name} (+${waId})` : `+${waId}`;
}

/** One message as chunk(s): "[WhatsApp · Ana (+44…) · 2026-11-30 14:05 UTC] Ana: text". */
export function whatsappMessageChunks(m: WaInboxMessage, ctx: { contact: string; business: string; timeZone: string }): ChunkInput[] {
  const at = new Date(m.timestamp * 1000);
  const who = m.direction === "in" ? ctx.contact : m.authorName ? `${m.authorName} (${ctx.business})` : ctx.business;
  const prefix = `[WhatsApp · ${ctx.contact} · ${whatsappDay(at, ctx.timeZone)} ${whatsappClock(at, ctx.timeZone)} ${ctx.timeZone}] ${who}${m.direction === "out" ? " → customer" : ""}:`;
  const parts = splitText(m.text || `[${m.type} message]`);
  return parts.map((part, i) => ({
    content: `${prefix}${parts.length > 1 ? ` (part ${i + 1}/${parts.length})` : ""} ${part}`,
    sourceUpdatedAt: at,
    metadata: { waMessageId: m.id, direction: m.direction, messageType: m.type, ...(parts.length > 1 ? { part: i } : {}) },
  }));
}

/** Only the per-message fields of a stored chunk's metadata (the rest is document metadata). */
export function chunkFromStored(row: { content: string; metadata: unknown; sourceUpdatedAt: Date | null }): ChunkInput | null {
  const md = (row.metadata ?? {}) as Record<string, unknown>;
  if (typeof md.waMessageId !== "string") return null;
  return {
    content: row.content,
    sourceUpdatedAt: row.sourceUpdatedAt,
    metadata: {
      waMessageId: md.waMessageId,
      direction: md.direction,
      messageType: md.messageType,
      ...(typeof md.part === "number" ? { part: md.part } : {}),
    },
  };
}

/** Stored chunks + new messages' chunks: a message seen again replaces its old chunks; ordered by time. */
export function mergeWhatsappChunks(stored: ChunkInput[], incoming: ChunkInput[]): ChunkInput[] {
  const idOf = (c: ChunkInput) => String((c.metadata as { waMessageId?: string } | undefined)?.waMessageId ?? "");
  const replaced = new Set(incoming.map(idOf));
  const all = [...stored.filter(c => !replaced.has(idOf(c))), ...incoming];
  const partOf = (c: ChunkInput) => Number((c.metadata as { part?: number } | undefined)?.part ?? 0);
  return all.sort(
    (a, b) => (a.sourceUpdatedAt?.getTime() ?? 0) - (b.sourceUpdatedAt?.getTime() ?? 0) || idOf(a).localeCompare(idOf(b)) || partOf(a) - partOf(b)
  );
}

/** Text of an approved template's body with its {{n}} / {{name}} placeholders filled in. */
export function renderTemplateText(text: string, params: Array<{ name?: string; value: string }>): string {
  return text.replace(/\{\{\s*([\w]+)\s*\}\}/g, (m, key: string) => {
    const byName = params.find(p => p.name === key);
    if (byName) return byName.value;
    const n = Number(key);
    return Number.isInteger(n) && n >= 1 && params[n - 1] ? params[n - 1].value : m;
  });
}
