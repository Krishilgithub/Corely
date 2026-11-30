/**
 * Outlook mail connector (CON-19, with CON-02/05/06/13/16 built in). Microsoft Graph, delegated Mail.Read.
 *
 * One document per conversation (Graph `conversationId`), like Gmail threads: subject, participants
 * and each message's new text (`uniqueBody`, so quoted history is not repeated) in order. File
 * attachments (PDF, Word, Excel, PowerPoint, text, CSV) up to MICROSOFT_MAX_ATTACHMENT_BYTES
 * (default 10 MB) are their own documents, with ids under the conversation so they go with it.
 *
 * Folders: every mail folder except Deleted Items, Junk, Drafts, Outbox and Conversation History.
 * Full sync (first run, lookback changed, weekly so old mail ages out): /mailFolders/{id}/messages/delta
 * with `receivedDateTime ge <now - lookback>` per folder, all pages, every conversation seen is
 * (re)indexed, then purgeUnseen. Incremental sync: the stored deltaLink per folder; changed messages
 * re-index their conversation, `@removed` ones re-index the conversation that held them (found through
 * the document's message_ids) and a conversation with nothing left is deleted. An expired delta token
 * falls back to a full sync.
 *
 * Lookback: Source.config.lookbackDays, else MICROSOFT_MAIL_LOOKBACK_DAYS, else 180 days.
 * Access: a mailbox is private: every document is restricted to the mailbox owner (Entra object id
 * and mailbox address).
 */
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import type { ConnectorSync, ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { deleteDocuments, purgeUnseen, upsertDocument, type AccessPrincipal, type DocumentAccessInput } from "@/modules/sources/pipeline";
import { extractText, fileKind, FileTooLargeError, formatBytes, UnsupportedFileError } from "@/modules/sources/parsers";
import {
  configOf,
  cursorOf,
  DeltaExpiredError,
  GraphClient,
  GraphError,
  graphClientForSource,
  htmlToText,
  loadMicrosoftSource,
  lookbackDays,
  mapPool,
  mergeSyncCursor,
  MicrosoftReconnectError,
  MICROSOFT_PROVIDER,
  odataString,
  shortError,
} from "./microsoft-graph";
import { ensureGraphSubscriptionsQuietly } from "./microsoft-subscriptions";

export const DEFAULT_LOOKBACK_DAYS = 180;
export const FULL_RESYNC_MS = 7 * 24 * 3600_000;
export const DEFAULT_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const CONCURRENCY = 3;
const MAX_FOLDERS = 200;
const MAX_RETRY_IDS = 500;
const MAX_MESSAGE_IDS = 300;
/** Folders whose mail is not indexed (well-known names). */
export const EXCLUDED_FOLDERS = ["deleteditems", "junkemail", "drafts", "outbox", "conversationhistory", "syncissues"];
const TEXT_BODY = { Prefer: 'outlook.body-content-type="text", odata.maxpagesize=100' };
const MESSAGE_FIELDS = "id,conversationId,subject,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,uniqueBody,body,bodyPreview,webLink,hasAttachments,isDraft,parentFolderId";

export interface OutlookRecipient {
  emailAddress?: { name?: string | null; address?: string | null } | null;
}

export interface OutlookMessage {
  id: string;
  conversationId?: string | null;
  subject?: string | null;
  from?: OutlookRecipient | null;
  toRecipients?: OutlookRecipient[] | null;
  ccRecipients?: OutlookRecipient[] | null;
  receivedDateTime?: string | null;
  sentDateTime?: string | null;
  uniqueBody?: { contentType?: string; content?: string | null } | null;
  body?: { contentType?: string; content?: string | null } | null;
  bodyPreview?: string | null;
  webLink?: string | null;
  hasAttachments?: boolean | null;
  isDraft?: boolean | null;
  parentFolderId?: string | null;
  "@removed"?: { reason?: string } | null;
}

export interface OutlookCursor {
  /** deltaLink per mail folder id. */
  folders?: Record<string, string>;
  lookbackDays?: number;
  fullSyncedAt?: string;
  /** Conversation ids that failed and are retried on the next incremental run. */
  retry?: string[];
}

export function conversationExternalId(conversationId: string): string {
  return `conv:${conversationId}`;
}

export function attachmentExternalId(conversationId: string, messageId: string, attachmentId: string): string {
  const key = createHash("sha256").update(`${messageId}\u0000${attachmentId}`).digest("hex").slice(0, 32);
  return `${conversationExternalId(conversationId)}/att/${key}`;
}

export function maxAttachmentBytes(): number {
  const n = Number(process.env.MICROSOFT_MAX_ATTACHMENT_BYTES);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_ATTACHMENT_BYTES;
}

// ── Document building (pure) ──────────────────────────────────────────────────

function person(r: OutlookRecipient | null | undefined): string {
  const name = r?.emailAddress?.name?.trim();
  const address = r?.emailAddress?.address?.trim();
  if (name && address && name.toLowerCase() !== address.toLowerCase()) return `${name} <${address}>`;
  return name || address || "";
}

export function cleanSubject(subject: string | null | undefined): string {
  const s = (subject ?? "").replace(/^\s*((re|fw|fwd|aw|wg|sv|vs)\s*:\s*)+/i, "").trim();
  return s || "(No subject)";
}

function messageTime(m: OutlookMessage): number {
  return Date.parse(m.receivedDateTime ?? m.sentDateTime ?? "") || 0;
}

function messageText(m: OutlookMessage): string {
  const part = m.uniqueBody?.content ?? m.body?.content ?? m.bodyPreview ?? "";
  const type = (m.uniqueBody?.content ? m.uniqueBody.contentType : m.body?.contentType) ?? "text";
  return (type.toLowerCase() === "html" ? htmlToText(part) : part.replace(/\r\n?/g, "\n")).trim();
}

export interface OutlookConversationDocument {
  title: string;
  content: string;
  url: string | null;
  sourceUpdatedAt: Date | null;
  metadata: Record<string, unknown>;
}

export function buildConversationDocument(conversationId: string, messages: OutlookMessage[], mailbox: string): OutlookConversationDocument {
  const ordered = [...messages].sort((a, b) => messageTime(a) - messageTime(b));
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  const title = cleanSubject(first?.subject);
  const participants = new Set<string>();
  for (const m of ordered) [m.from, ...(m.toRecipients ?? []), ...(m.ccRecipients ?? [])].map(person).filter(Boolean).forEach(p => participants.add(p));

  const lines = [`Subject: ${title}`, `Mailbox: ${mailbox}`];
  if (participants.size) lines.push(`Participants: ${[...participants].slice(0, 50).join("; ")}`);
  for (const m of ordered) {
    const when = m.receivedDateTime ?? m.sentDateTime;
    const to = (m.toRecipients ?? []).map(person).filter(Boolean).join(", ");
    lines.push("", `From: ${person(m.from) || "Unknown sender"}${when ? ` · ${when}` : ""}${to ? `\nTo: ${to}` : ""}`);
    const text = messageText(m);
    if (text) lines.push(text);
  }
  const lastAt = last ? messageTime(last) : 0;
  return {
    title,
    content: lines.join("\n"),
    url: last?.webLink ?? first?.webLink ?? null,
    sourceUpdatedAt: lastAt ? new Date(lastAt) : null,
    metadata: {
      provider: MICROSOFT_PROVIDER,
      scopes: [],
      source_type: "microsoft_outlook",
      document_title: title,
      file_type: "email_thread",
      url: last?.webLink ?? null,
      conversation_id: conversationId,
      message_ids: ordered.map(m => m.id).slice(-MAX_MESSAGE_IDS),
      message_count: ordered.length,
      participants: [...participants].slice(0, 50),
    },
  };
}

// ── Run state ────────────────────────────────────────────────────────────────

interface OutlookRun {
  client: GraphClient;
  sourceId: string;
  runId: string;
  mailbox: string;
  access: DocumentAccessInput;
  lookbackDays: number;
  excludedFolderIds: Set<string>;
  incremental: boolean;
  failedConversations: Set<string>;
  failures: number;
  skipped: Map<string, number>;
  toDelete: Set<string>;
}

function noteSkip(run: OutlookRun, reason: string) {
  run.skipped.set(reason, (run.skipped.get(reason) ?? 0) + 1);
}

function summary(run: OutlookRun): ConnectorSyncResult {
  const parts: string[] = [];
  if (run.failures) parts.push(`${run.failures} conversation${run.failures === 1 ? "" : "s"} or attachment${run.failures === 1 ? "" : "s"} could not be read and will be retried`);
  const skips = [...run.skipped.entries()].map(([reason, n]) => `${n} attachment${n === 1 ? "" : "s"} ${reason}`);
  if (skips.length) parts.push(`skipped ${skips.join(", ")}`);
  if (!parts.length) return {};
  return { status: run.failures ? "partial" : undefined, error: `${parts.join("; ")}.` };
}

// ── Folders ──────────────────────────────────────────────────────────────────

/** Ids of the well-known folders we skip (missing ones are ignored). */
export async function excludedFolderIds(client: GraphClient): Promise<Set<string>> {
  const responses = await client.batch(EXCLUDED_FOLDERS.map(name => ({ id: name, method: "GET" as const, url: `/me/mailFolders/${name}?$select=id` })));
  const ids = new Set<string>();
  for (const r of responses.values()) {
    const id = (r.body as { id?: string } | undefined)?.id;
    if (r.status === 200 && id) ids.add(id);
  }
  return ids;
}

interface MailFolder {
  id: string;
  displayName?: string;
  childFolderCount?: number;
}

export async function listMailFolders(client: GraphClient, excluded: Set<string>): Promise<MailFolder[]> {
  const out: MailFolder[] = [];
  const walk = async (url: string, depth: number) => {
    const folders = await client.collect<MailFolder>(url);
    for (const f of folders) {
      if (out.length >= MAX_FOLDERS) return;
      if (excluded.has(f.id)) continue;
      out.push(f);
      if ((f.childFolderCount ?? 0) > 0 && depth < 4) {
        await walk(`/me/mailFolders/${encodeURIComponent(f.id)}/childFolders?$select=id,displayName,childFolderCount&$top=100`, depth + 1);
      }
    }
  };
  await walk("/me/mailFolders?$select=id,displayName,childFolderCount&$top=100", 0);
  return out;
}

// ── Attachments ──────────────────────────────────────────────────────────────

interface OutlookAttachment {
  id: string;
  name?: string | null;
  contentType?: string | null;
  size?: number | null;
  isInline?: boolean | null;
  "@odata.type"?: string;
}

class SkipAttachment extends Error {}

async function attachmentText(run: OutlookRun, messageId: string, att: OutlookAttachment): Promise<string> {
  const limit = maxAttachmentBytes();
  let bytes: Buffer;
  try {
    bytes = await run.client.download(`/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(att.id)}/$value`, limit);
  } catch (err) {
    if (err instanceof GraphError && err.status === 413) throw new FileTooLargeError(att.size ?? limit + 1, limit);
    throw err;
  }
  try {
    return await extractText({ data: bytes, mimeType: att.contentType, fileName: att.name, maxBytes: limit });
  } catch (err) {
    if (err instanceof FileTooLargeError || err instanceof UnsupportedFileError) throw err;
    throw new SkipAttachment("that could not be read");
  }
}

async function indexAttachments(run: OutlookRun, conversationId: string, title: string, url: string | null, messages: OutlookMessage[]): Promise<Set<string>> {
  const present = new Set<string>();
  const limit = maxAttachmentBytes();
  for (const message of messages) {
    if (!message.hasAttachments) continue;
    let attachments: OutlookAttachment[];
    try {
      attachments = await run.client.collect<OutlookAttachment>(
        `/me/messages/${encodeURIComponent(message.id)}/attachments?$select=id,name,contentType,size,isInline`
      );
    } catch (err) {
      if (err instanceof MicrosoftReconnectError) throw err;
      console.warn(`[Outlook] Attachments of a message in ${conversationId.slice(0, 12)}… failed: ${shortError(err)}`);
      run.failures++;
      run.failedConversations.add(conversationId);
      // Keep what we had: mark the stored attachments of this conversation as present.
      const stored = await prisma.document.findMany({
        where: { sourceId: run.sourceId, externalId: { startsWith: `${conversationExternalId(conversationId)}/att/` } },
        select: { externalId: true },
      });
      stored.forEach(s => present.add(s.externalId));
      continue;
    }
    for (const att of attachments) {
      if (att["@odata.type"] && att["@odata.type"] !== "#microsoft.graph.fileAttachment") continue; // items, references
      if (att.isInline) continue; // signatures, embedded images
      const kind = fileKind({ mimeType: att.contentType, fileName: att.name });
      if (!kind) continue;
      if ((att.size ?? 0) > limit) {
        noteSkip(run, `larger than ${formatBytes(limit)}`);
        continue;
      }
      const externalId = attachmentExternalId(conversationId, message.id, att.id);
      const name = att.name || "attachment";
      const attTitle = `${name} (attachment in "${title}")`;
      const sentAt = message.receivedDateTime ? new Date(message.receivedDateTime) : null;
      // An attachment never changes: reuse the stored text instead of downloading it again.
      const existing = await prisma.document.findUnique({
        where: { sourceId_externalId: { sourceId: run.sourceId, externalId } },
        select: { rawContent: true, indexStatus: true },
      });
      let content: string;
      try {
        content = existing?.indexStatus === "indexed" && existing.rawContent ? existing.rawContent : await attachmentText(run, message.id, att);
      } catch (err) {
        if (err instanceof MicrosoftReconnectError) throw err;
        if (err instanceof FileTooLargeError) {
          noteSkip(run, `larger than ${formatBytes(limit)}`);
          continue;
        }
        if (err instanceof UnsupportedFileError) continue;
        if (err instanceof SkipAttachment) {
          noteSkip(run, err.message);
          continue;
        }
        console.warn(`[Outlook] Attachment download failed: ${shortError(err)}`);
        run.failures++;
        run.failedConversations.add(conversationId);
        if (existing?.rawContent) present.add(externalId);
        continue;
      }
      if (!content.trim()) continue;
      present.add(externalId);
      await upsertDocument({
        runId: run.runId,
        sourceId: run.sourceId,
        externalId,
        title: attTitle,
        url,
        fileType: kind,
        content,
        sourceUpdatedAt: sentAt,
        access: run.access,
        metadata: {
          provider: MICROSOFT_PROVIDER,
          scopes: [],
          source_type: "microsoft_outlook",
          document_title: attTitle,
          file_type: kind,
          url,
          conversation_id: conversationId,
          message_id: message.id,
          attachment: true,
          filename: name,
        },
      });
    }
  }
  return present;
}

// ── Conversations ────────────────────────────────────────────────────────────

async function removeConversation(run: OutlookRun, conversationId: string) {
  const prefix = conversationExternalId(conversationId);
  run.toDelete.add(prefix);
  const attachments = await prisma.document.findMany({
    where: { sourceId: run.sourceId, externalId: { startsWith: `${prefix}/att/` } },
    select: { externalId: true },
  });
  attachments.forEach(a => run.toDelete.add(a.externalId));
}

/** A conversation we could not read: re-upsert the stored copy so a full run's purge keeps it. */
async function keepStoredConversation(run: OutlookRun, conversationId: string) {
  const prefix = conversationExternalId(conversationId);
  const stored = await prisma.document.findMany({
    where: { sourceId: run.sourceId, OR: [{ externalId: prefix }, { externalId: { startsWith: `${prefix}/att/` } }] },
    select: { externalId: true, title: true, url: true, fileType: true, rawContent: true, sourceUpdatedAt: true },
  });
  for (const doc of stored) {
    if (!doc.rawContent) continue;
    await upsertDocument({
      runId: run.runId,
      sourceId: run.sourceId,
      externalId: doc.externalId,
      title: doc.title,
      url: doc.url,
      fileType: doc.fileType,
      content: doc.rawContent,
      sourceUpdatedAt: doc.sourceUpdatedAt,
    }).catch(() => undefined);
  }
}

export async function conversationMessages(client: GraphClient, conversationId: string): Promise<OutlookMessage[]> {
  // No $orderby: combined with this $filter Graph may answer InefficientFilter. Sorted locally.
  return client.collect<OutlookMessage>(
    `/me/messages?$filter=${encodeURIComponent(`conversationId eq ${odataString(conversationId)}`)}&$select=${MESSAGE_FIELDS}&$top=50`,
    { headers: TEXT_BODY, max: 500 }
  );
}

async function indexConversation(run: OutlookRun, conversationId: string): Promise<void> {
  let messages: OutlookMessage[];
  try {
    messages = await conversationMessages(run.client, conversationId);
  } catch (err) {
    if (err instanceof MicrosoftReconnectError) throw err;
    console.warn(`[Outlook] Conversation ${conversationId.slice(0, 12)}… failed: ${shortError(err)}`);
    run.failures++;
    run.failedConversations.add(conversationId);
    await keepStoredConversation(run, conversationId);
    return;
  }

  const kept = messages.filter(m => !m.isDraft && !(m.parentFolderId && run.excludedFolderIds.has(m.parentFolderId)));
  const cutoff = Date.now() - run.lookbackDays * 86_400_000;
  const lastAt = Math.max(0, ...kept.map(messageTime));
  if (!kept.length || (lastAt > 0 && lastAt < cutoff)) {
    // Deleted, moved to Deleted Items/Junk, only drafts, or older than the lookback window.
    if (run.incremental) await removeConversation(run, conversationId);
    return;
  }

  const doc = buildConversationDocument(conversationId, kept, run.mailbox);
  const externalId = conversationExternalId(conversationId);
  if (doc.content.trim().length >= 20) {
    await upsertDocument({
      runId: run.runId,
      sourceId: run.sourceId,
      externalId,
      title: doc.title,
      url: doc.url,
      fileType: "email_thread",
      content: doc.content,
      sourceUpdatedAt: doc.sourceUpdatedAt,
      access: run.access,
      metadata: doc.metadata,
    });
  } else if (run.incremental) {
    run.toDelete.add(externalId);
  }

  const present = await indexAttachments(run, conversationId, doc.title, doc.url, kept);
  if (run.incremental) {
    const stored = await prisma.document.findMany({
      where: { sourceId: run.sourceId, externalId: { startsWith: `${externalId}/att/` } },
      select: { externalId: true },
    });
    for (const s of stored) if (!present.has(s.externalId)) run.toDelete.add(s.externalId);
  }
}

/** Conversation ids whose stored documents mention these message ids (for @removed messages). */
async function conversationsOfMessages(sourceId: string, messageIds: string[]): Promise<string[]> {
  const out = new Set<string>();
  for (const id of messageIds.slice(0, 1000)) {
    const docs = await prisma.document.findMany({
      where: { sourceId, metadata: { path: ["message_ids"], array_contains: [id] } },
      select: { metadata: true },
      take: 5,
    });
    for (const d of docs) {
      const cid = (d.metadata as { conversation_id?: unknown } | null)?.conversation_id;
      if (typeof cid === "string") out.add(cid);
    }
  }
  return [...out];
}

function deltaUrl(folderId: string, lookback: number): string {
  const since = new Date(Date.now() - lookback * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  return `/me/mailFolders/${encodeURIComponent(folderId)}/messages/delta?$select=id,conversationId,receivedDateTime,isDraft,parentFolderId&$filter=${encodeURIComponent(`receivedDateTime ge ${since}`)}`;
}

/** Walk one folder's delta; collect touched conversation ids and removed message ids. */
async function walkFolderDelta(
  client: GraphClient,
  url: string,
  touched: Set<string>,
  removed: Set<string>
): Promise<string | null> {
  return client.delta<OutlookMessage>(
    url,
    async items => {
      for (const m of items) {
        if (m["@removed"]) {
          if (m.id) removed.add(m.id);
          continue;
        }
        if (m.conversationId && !m.isDraft) touched.add(m.conversationId);
      }
    },
    { Prefer: "odata.maxpagesize=200" }
  );
}

// ── Full and incremental runs ─────────────────────────────────────────────────

async function fullSync(run: OutlookRun, folders: MailFolder[]): Promise<ConnectorSyncResult> {
  const touched = new Set<string>();
  const removed = new Set<string>();
  const links: Record<string, string> = {};
  for (const folder of folders) {
    const link = await walkFolderDelta(run.client, deltaUrl(folder.id, run.lookbackDays), touched, removed);
    if (link) links[folder.id] = link;
  }
  await mapPool([...touched], CONCURRENCY, id => indexConversation(run, id));
  await purgeUnseen({ runId: run.runId, sourceId: run.sourceId });
  await mergeSyncCursor(run.sourceId, {
    folders: links,
    lookbackDays: run.lookbackDays,
    fullSyncedAt: new Date().toISOString(),
    retry: [...run.failedConversations].slice(0, MAX_RETRY_IDS),
  });
  return summary(run);
}

async function incrementalSync(run: OutlookRun, folders: MailFolder[], cursor: OutlookCursor): Promise<ConnectorSyncResult> {
  const touched = new Set<string>(cursor.retry ?? []);
  const removed = new Set<string>();
  const links: Record<string, string> = { ...(cursor.folders ?? {}) };
  const current = new Set(folders.map(f => f.id));
  for (const id of Object.keys(links)) if (!current.has(id)) delete links[id]; // folder deleted: its mail moved to Deleted Items → @removed elsewhere or found below

  for (const folder of folders) {
    // A folder created since the last full run starts with a filtered initial delta.
    const link = await walkFolderDelta(run.client, links[folder.id] ?? deltaUrl(folder.id, run.lookbackDays), touched, removed);
    if (link) links[folder.id] = link;
  }
  for (const cid of await conversationsOfMessages(run.sourceId, [...removed])) touched.add(cid);

  const failedDocs = await prisma.document.findMany({
    where: { sourceId: run.sourceId, indexStatus: "failed" },
    select: { metadata: true },
    take: MAX_RETRY_IDS,
  });
  for (const d of failedDocs) {
    const cid = (d.metadata as { conversation_id?: unknown } | null)?.conversation_id;
    if (typeof cid === "string") touched.add(cid);
  }

  await mapPool([...touched], CONCURRENCY, id => indexConversation(run, id));
  if (run.toDelete.size) await deleteDocuments({ runId: run.runId, sourceId: run.sourceId, externalIds: [...run.toDelete] });
  await mergeSyncCursor(run.sourceId, { folders: links, retry: [...run.failedConversations].slice(0, MAX_RETRY_IDS) });
  return summary(run);
}

// ── Entry point ───────────────────────────────────────────────────────────────

export const syncMicrosoftOutlook: ConnectorSync = async (sourceId: string, ctx: ConnectorSyncContext) => {
  const source = await loadMicrosoftSource(sourceId, "microsoft_outlook");
  const client = await graphClientForSource(source);
  const config = configOf(source);

  const me = await client.get<{ id: string; mail?: string | null; userPrincipalName?: string | null }>("/me?$select=id,mail,userPrincipalName");
  const mailbox = (me.mail ?? config.email ?? me.userPrincipalName ?? "").toLowerCase();
  if (!mailbox) throw new Error("Outlook did not return the mailbox address");

  const principals: AccessPrincipal[] = [{ type: "external_user", id: me.id, provider: MICROSOFT_PROVIDER }, { type: "email", id: mailbox }];
  const days = lookbackDays(config, "MICROSOFT_MAIL_LOOKBACK_DAYS", DEFAULT_LOOKBACK_DAYS);
  const excluded = await excludedFolderIds(client);
  const folders = await listMailFolders(client, excluded);

  const newRun = (incremental: boolean): OutlookRun => ({
    client,
    sourceId,
    runId: ctx.runId,
    mailbox,
    access: { mode: "restricted", principals },
    lookbackDays: days,
    excludedFolderIds: excluded,
    incremental,
    failedConversations: new Set(),
    failures: 0,
    skipped: new Map(),
    toDelete: new Set(),
  });

  const cursor = cursorOf<OutlookCursor>(source);
  const fullSyncedAt = cursor.fullSyncedAt ? Date.parse(cursor.fullSyncedAt) : NaN;
  const fullDue =
    !cursor.folders ||
    Object.keys(cursor.folders).length === 0 ||
    cursor.lookbackDays !== days ||
    !Number.isFinite(fullSyncedAt) ||
    Date.now() - fullSyncedAt > FULL_RESYNC_MS;

  let result: ConnectorSyncResult | null = null;
  if (!fullDue) {
    try {
      result = await incrementalSync(newRun(true), folders, cursor);
    } catch (err) {
      if (!(err instanceof DeltaExpiredError)) throw err;
      console.info(`[Outlook] Source ${sourceId}: delta token expired, running a full sync.`);
    }
  }
  result ??= await fullSync(newRun(false), folders);
  await ensureGraphSubscriptionsQuietly(client, source, ["me/messages"]);
  return result;
};
