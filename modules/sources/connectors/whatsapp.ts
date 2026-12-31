/**
 * WhatsApp Business (Cloud API) connector (CON-19).
 *
 * There is no history API: Noviant indexes messages from the moment the number is connected, as they
 * arrive by webhook (app/api/webhooks/whatsapp), plus the template messages Noviant itself sends
 * (lib/actions/providers/whatsapp.ts) and echoes of messages sent from the WhatsApp Business app.
 * Webhooks append to the source's inbox (whatsapp-webhooks.ts); this sync drains it:
 *  - messages are grouped per contact per day (in the source's time zone, default UTC) into one
 *    document each, `whatsapp-<phone number id>-<contact>-<day>`, one chunk per message with the
 *    message's own timestamp; new messages are merged into the day's existing chunks;
 *  - documents (PDF, Word, Excel, PowerPoint, text/CSV) up to WHATSAPP_MAX_MEDIA_BYTES (5 MB) are
 *    downloaded and their text added to the message; images, audio and video stay placeholders;
 *  - scheduled/manual runs also check the token still works (and refresh the number's name).
 *
 * Access: chats are one business's private conversations with customers. Documents follow the source's
 * visibility (`source`), and the source is created private to the person who connected it
 * (config.permissions "private"); they can share it with roles or everyone from the source settings.
 */
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { appUrl } from "@/lib/app-url";
import { scopeMetadata } from "@/lib/document-scope";
import { assertWithinLimit } from "@/lib/billing/limits";
import type { ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { upsertDocument, type ChunkInput } from "@/modules/sources/pipeline";
import { extractText, fileKind } from "@/modules/sources/parsers";
import {
  downloadWhatsappMedia,
  getPhoneNumber,
  listWabaPhoneNumbers,
  subscribeAppToWaba,
  whatsappMetaApp,
  WhatsappAuthError,
  WHATSAPP_PROVIDER,
  type GraphCredentials,
  type GraphDeps,
  type WhatsappPhoneNumber,
} from "./whatsapp-api";
import {
  chunkFromStored,
  contactLabel,
  groupWhatsappMessages,
  mergeWhatsappChunks,
  safeTimeZone,
  whatsappMessageChunks,
  type WaInboxMessage,
} from "./whatsapp-messages";
import { readWhatsappInbox, removeFromWhatsappInbox, whatsappConfig, whatsappVerifyTokenFor, type WhatsappSourceConfig } from "./whatsapp-webhooks";
import { OutOfTime, budgetMs, continueLater, deadline } from "./zendesk-intercom-common";

const DEFAULT_MEDIA_BYTES = 5 * 1024 * 1024;
const MAX_MEDIA_TEXT = 50_000;
/** Scheduled runs only check the token and drain leftovers; messages arrive by webhook. */
export const WHATSAPP_SYNC_INTERVAL_MINUTES = 24 * 60;

export interface WhatsappSyncDeps extends GraphDeps {
  budgetMs?: number;
  now?: () => number;
  continueLater?: (source: { id: string; workspaceId: string }) => Promise<void>;
}

export function maxMediaBytes(): number {
  const n = Number(process.env.WHATSAPP_MAX_MEDIA_BYTES);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MEDIA_BYTES;
}

/** Token + app secret of a source (the secret adds appsecret_proof to calls). */
export function whatsappCredentials(source: { accessToken: string | null; config: unknown }): GraphCredentials {
  if (!source.accessToken) throw new WhatsappAuthError("This WhatsApp source has no access token. Reconnect WhatsApp Business from Sources.");
  const cfg = whatsappConfig(source.config);
  let appSecret: string | null = null;
  if (cfg.appSecret) {
    try {
      appSecret = decrypt(cfg.appSecret);
    } catch {
      appSecret = null;
    }
  } else if (cfg.connection === "embedded") {
    appSecret = whatsappMetaApp().appSecret;
  }
  return { token: decrypt(source.accessToken), appSecret };
}

export async function syncWhatsapp(sourceId: string, ctx: ConnectorSyncContext): Promise<ConnectorSyncResult | void> {
  return runWhatsappSync(sourceId, ctx);
}

export async function runWhatsappSync(sourceId: string, ctx: ConnectorSyncContext, deps: WhatsappSyncDeps = {}): Promise<ConnectorSyncResult | void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, workspaceId: true, accessToken: true, config: true, syncCursor: true },
  });
  if (!source) return;
  const cfg = whatsappConfig(source.config);
  if (!cfg.phoneNumberId) throw new Error("This WhatsApp source has no phone number. Reconnect WhatsApp Business from Sources.");
  const creds = whatsappCredentials(source);
  const checkTime = deadline(budgetMs(deps.budgetMs), deps.now);
  const timeZone = safeTimeZone(cfg.timezone);

  // Health check: the token still works, and the number's display name/phone are current.
  if (ctx.trigger !== "webhook") {
    const phone = await getPhoneNumber(creds, cfg.phoneNumberId, deps);
    if (phone.display_phone_number !== cfg.displayPhoneNumber || phone.verified_name !== cfg.verifiedName) {
      const latest = await prisma.source.findUnique({ where: { id: source.id }, select: { config: true } });
      await prisma.source.updateMany({
        where: { id: source.id },
        data: { config: { ...whatsappConfig(latest?.config), displayPhoneNumber: phone.display_phone_number ?? null, verifiedName: phone.verified_name ?? null } as object },
      });
    }
    cfg.displayPhoneNumber = phone.display_phone_number ?? cfg.displayPhoneNumber;
    cfg.verifiedName = phone.verified_name ?? cfg.verifiedName;
  }

  const inbox = readWhatsappInbox(source.syncCursor);
  const ours = inbox.filter(m => m.phoneNumberId === cfg.phoneNumberId);
  // Messages for another number of the same account are not this source's to keep.
  const foreign = inbox.filter(m => m.phoneNumberId !== cfg.phoneNumberId).map(m => m.id);
  if (foreign.length) await removeFromWhatsappInbox(source.id, foreign);

  const business = cfg.verifiedName || (cfg.displayPhoneNumber ? `+${cfg.displayPhoneNumber.replace(/\D/g, "")}` : "Business");
  const processed: string[] = [];
  let failed = 0;
  let paused = false;
  try {
    for (const group of groupWhatsappMessages(ours, timeZone)) {
      checkTime();
      const existingDoc = await prisma.document.findUnique({
        where: { sourceId_externalId: { sourceId: source.id, externalId: group.externalId } },
        select: { id: true, metadata: true },
      });
      const storedChunks = existingDoc
        ? (
            await prisma.documentChunk.findMany({
              where: { documentId: existingDoc.id },
              orderBy: { chunkIndex: "asc" },
              select: { content: true, metadata: true, sourceUpdatedAt: true },
            })
          )
            .map(chunkFromStored)
            .filter((c): c is ChunkInput => c !== null)
        : [];
      const storedIds = new Set(storedChunks.map(c => String((c.metadata as { waMessageId?: string }).waMessageId)));
      const storedMeta = (existingDoc?.metadata ?? {}) as { contactName?: string | null };
      const name = group.contactName ?? storedMeta.contactName ?? null;
      const contact = contactLabel(name, group.contactWaId);

      const incoming: ChunkInput[] = [];
      for (const m of group.messages) {
        const message = storedIds.has(m.id) ? m : await withMediaText(m, creds, deps);
        incoming.push(...whatsappMessageChunks(message, { contact, business, timeZone }));
      }
      const chunks = mergeWhatsappChunks(storedChunks, incoming);
      const last = chunks[chunks.length - 1]?.sourceUpdatedAt ?? null;
      const result = await upsertDocument({
        runId: ctx.runId,
        sourceId: source.id,
        externalId: group.externalId,
        title: `WhatsApp: ${contact} · ${group.day}`,
        url: `https://wa.me/${group.contactWaId}`,
        fileType: "whatsapp_chat",
        content: "",
        chunks,
        sourceUpdatedAt: last,
        access: { mode: "source" },
        metadata: {
          ...scopeMetadata(WHATSAPP_PROVIDER, []),
          phoneNumberId: group.phoneNumberId,
          contactWaId: group.contactWaId,
          contactName: name,
          day: group.day,
          timeZone,
          messageCount: new Set(chunks.map(c => (c.metadata as { waMessageId?: string }).waMessageId)).size,
        },
      });
      // A failed embedding keeps the messages in the inbox so the next run retries them.
      if (result.status === "failed") failed++;
      else processed.push(...group.messages.map(m => m.id));
    }
  } catch (err) {
    if (!(err instanceof OutOfTime)) {
      await removeFromWhatsappInbox(source.id, processed).catch(() => undefined);
      throw err;
    }
    paused = true;
  }
  await removeFromWhatsappInbox(source.id, processed);

  // New messages that arrived during this run (their webhook found this sync running) get another pass.
  const after = await prisma.source.findUnique({ where: { id: source.id }, select: { syncCursor: true } });
  const leftover = readWhatsappInbox(after?.syncCursor).length;
  if (paused || (leftover > 0 && failed === 0)) {
    await (deps.continueLater ?? continueLater)(source).catch(err =>
      console.error("[WhatsApp] Could not queue the continuation:", err instanceof Error ? err.message : err)
    );
  }
  if (paused) return { status: "partial", error: "Still indexing WhatsApp messages: this run stopped at its time limit and continues automatically." };
  return { status: failed > 0 ? "partial" : "succeeded" };
}

/** Download a small document attached to a message and append its text. Failures leave a note. */
async function withMediaText(m: WaInboxMessage, creds: GraphCredentials, deps: GraphDeps): Promise<WaInboxMessage> {
  if (!m.media?.id || m.type !== "document") return m;
  if (!fileKind({ mimeType: m.media.mimeType, fileName: m.media.filename })) return m;
  try {
    const file = await downloadWhatsappMedia(creds, m.media.id, maxMediaBytes(), deps);
    if (!file) return { ...m, text: `${m.text}\n[Not indexed: the file is larger than ${Math.round(maxMediaBytes() / 1024 / 1024)} MB]` };
    const text = await extractText({ data: file.data, mimeType: m.media.mimeType ?? file.mimeType, fileName: m.media.filename, maxBytes: maxMediaBytes() });
    if (!text.trim()) return m;
    return { ...m, text: `${m.text}\n${text.length > MAX_MEDIA_TEXT ? `${text.slice(0, MAX_MEDIA_TEXT)}…` : text}` };
  } catch (err) {
    if (err instanceof WhatsappAuthError) throw err;
    console.warn("[WhatsApp] Could not read a document:", err instanceof Error ? err.message : err);
    return { ...m, text: `${m.text}\n[The document could not be read]` };
  }
}

// ── Connecting a number (manual form and Embedded Signup) ────────────────────

export class WhatsappConnectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WhatsappConnectError";
  }
}

export interface WhatsappConnectInput {
  workspaceId: string;
  userId: string;
  token: string;
  phoneNumberId: string;
  wabaId: string;
  /** The Meta app secret (manual connect; Embedded Signup uses Noviant's app secret from env). */
  appSecret: string | null;
  connection: "manual" | "embedded";
  tokenExpiresInSeconds?: number | null;
  /** Already-known phone details (Embedded Signup lists them first). */
  phone?: WhatsappPhoneNumber;
}

export interface WhatsappConnectResult {
  source: { id: string; workspaceId: string };
  created: boolean;
  phone: WhatsappPhoneNumber;
  webhook: { status: "subscribed" | "app_level" | "manual"; callbackUrl: string; verifyToken: string; error: string | null };
}

export function whatsappCallbackUrl(sourceId: string): string {
  return appUrl(`/api/webhooks/whatsapp/${sourceId}`);
}

/**
 * Validate the credentials against the Graph API, create (or update this person's) source for the
 * number, and subscribe the app to the account's webhooks with this source's own callback URL and
 * verify token. Throws WhatsappConnectError (a message for the person), WhatsappAuthError or
 * LimitExceededError.
 */
export async function connectWhatsappNumber(input: WhatsappConnectInput, deps: GraphDeps = {}): Promise<WhatsappConnectResult> {
  const creds: GraphCredentials = { token: input.token, appSecret: input.connection === "manual" ? input.appSecret : whatsappMetaApp().appSecret };
  let phone: WhatsappPhoneNumber;
  try {
    phone = input.phone ?? (await getPhoneNumber(creds, input.phoneNumberId, deps));
    const numbers = await listWabaPhoneNumbers(creds, input.wabaId, deps);
    if (!numbers.some(n => n.id === input.phoneNumberId)) {
      throw new WhatsappConnectError("That phone number ID doesn't belong to this WhatsApp Business Account. Check both IDs in WhatsApp Manager → API Setup.");
    }
  } catch (err) {
    if (err instanceof WhatsappConnectError || err instanceof WhatsappAuthError) throw err;
    const msg = err instanceof Error ? err.message : "";
    if (/appsecret_proof/i.test(msg)) throw new WhatsappConnectError("The app secret doesn't match the app this token was created for. Copy it from your Meta app: App settings → Basic.");
    throw new WhatsappConnectError(`Meta didn't accept these details: ${msg.replace(/^WhatsApp API:\s*/, "") || "unknown error"}`);
  }

  const mine = await prisma.source.findMany({
    where: { workspaceId: input.workspaceId, userId: input.userId, type: WHATSAPP_PROVIDER },
    select: { id: true, workspaceId: true, config: true },
  });
  const existing = mine.find(s => whatsappConfig(s.config).phoneNumberId === input.phoneNumberId);
  const previous = existing ? whatsappConfig(existing.config) : null;
  const verifyToken = (existing ? whatsappVerifyTokenFor(existing.config) : null) ?? randomBytes(24).toString("base64url");
  const name = phone.verified_name ? `${phone.verified_name} (WhatsApp)` : `WhatsApp ${phone.display_phone_number ?? input.phoneNumberId}`;
  const config: WhatsappSourceConfig & Record<string, unknown> = {
    ...((existing?.config ?? {}) as Record<string, unknown>),
    phoneNumberId: input.phoneNumberId,
    wabaId: input.wabaId,
    displayPhoneNumber: phone.display_phone_number ?? null,
    verifiedName: phone.verified_name ?? null,
    connection: input.connection,
    verifyToken: encrypt(verifyToken),
    timezone: previous?.timezone ?? "UTC",
    // Customer chats are private to whoever connected the number until they share the source.
    permissions: (existing?.config as { permissions?: unknown } | undefined)?.permissions ?? "private",
  };
  if (input.connection === "manual" && input.appSecret) config.appSecret = encrypt(input.appSecret);
  if (input.connection === "embedded") delete config.appSecret;

  const tokenColumns = {
    accessToken: encrypt(input.token),
    refreshToken: null,
    tokenExpiry: input.tokenExpiresInSeconds ? new Date(Date.now() + input.tokenExpiresInSeconds * 1000) : null,
  };
  let source: { id: string; workspaceId: string };
  if (existing) {
    source = await prisma.source.update({
      where: { id: existing.id },
      data: { ...tokenColumns, name, status: "idle", errorMessage: null, config: config as object },
      select: { id: true, workspaceId: true },
    });
  } else {
    await assertWithinLimit(input.workspaceId, "sources");
    source = await prisma.source.create({
      data: {
        workspaceId: input.workspaceId,
        userId: input.userId,
        type: WHATSAPP_PROVIDER,
        name,
        status: "idle",
        itemsIndexed: 0,
        ...tokenColumns,
        syncIntervalMinutes: WHATSAPP_SYNC_INTERVAL_MINUTES,
        config: config as object,
      },
      select: { id: true, workspaceId: true },
    });
  }

  // Subscribe the app with this source's own callback (Meta verifies it with a GET right now, which
  // reads the verify token saved above). If the override is refused, subscribe without it so the
  // app-level callback (/api/webhooks/whatsapp, routed by phone number id) receives the messages.
  const callbackUrl = whatsappCallbackUrl(source.id);
  let webhook: WhatsappConnectResult["webhook"];
  try {
    await subscribeAppToWaba(creds, input.wabaId, { callbackUrl, verifyToken }, deps);
    webhook = { status: "subscribed", callbackUrl, verifyToken, error: null };
  } catch (err) {
    const error = err instanceof Error ? err.message.replace(/^WhatsApp API:\s*/, "").slice(0, 200) : "unknown error";
    try {
      await subscribeAppToWaba(creds, input.wabaId, null, deps);
      webhook = { status: input.connection === "embedded" ? "app_level" : "manual", callbackUrl, verifyToken, error };
    } catch {
      webhook = { status: "manual", callbackUrl, verifyToken, error };
    }
  }
  await prisma.source.update({
    where: { id: source.id },
    data: { config: { ...config, webhook: { status: webhook.status, error: webhook.error, checkedAt: new Date().toISOString() } } as object },
  });
  return { source, created: !existing, phone, webhook };
}
