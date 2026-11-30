/**
 * Gmail connector (CON-02, CON-05, CON-06, CON-09, CON-13, CON-16).
 *
 * Runs inside the `source.sync` job and writes only through the ingestion pipeline.
 *
 * Full sync (first run, lookback changed, history too old, or weekly): every thread matching
 * `newer_than:<lookback>d` plus the filter (default: no Promotions/Social), all pages, then
 * purgeUnseen. The mailbox historyId is read BEFORE listing so nothing that arrives meanwhile is lost.
 * Incremental sync: users.history.list from Source.syncCursor.historyId; each touched thread is
 * re-read. Deleted, trashed or spam-only threads are removed with deleteDocuments. Google answers
 * 404 when the historyId is too old (about a week), and we fall back to a full sync.
 *
 * Each thread is one document (sourceUpdatedAt = its last message). Attachments (PDF, Word, Excel,
 * PowerPoint, text, CSV) up to GMAIL_MAX_ATTACHMENT_BYTES (default 10 MB) are their own documents,
 * with ids under the thread so they are removed with it. A mailbox is private: every document is
 * restricted to the mailbox owner's address.
 * Push (CON-05): with GMAIL_PUBSUB_TOPIC set, each sync keeps a users.watch on the mailbox
 * (gmail-push.ts); Pub/Sub delivers changes to /api/webhooks/gmail, which queues a hinted sync.
 */

import { google, type gmail_v1 } from "googleapis";
import { prisma } from "@/lib/db";
import { errorStatus } from "@/lib/retry";
import type { ConnectorSync, ConnectorSyncContext, ConnectorSyncResult } from "@/lib/jobs/connectors";
import { deleteDocuments, purgeUnseen, upsertDocument, type DocumentAccessInput } from "@/modules/sources/pipeline";
import { extractText, fileKind, FileTooLargeError, formatBytes, UnsupportedFileError } from "@/modules/sources/parsers";
import {
  attachmentExternalId,
  buildGmailThreadDocument,
  collectAttachments,
  extractHeader,
  isIndexableMessage,
  threadIdOfExternalId,
  type GmailAttachment,
  type GmailMessage,
} from "./gmail-utils";
import { authorizedGoogleClient, googleCall, GoogleReconnectError, mapPool, mergeSyncCursor, shortError } from "./google-auth";
import { ensureGmailWatch } from "./gmail-push";

const PRODUCT = "Gmail" as const;

export const DEFAULT_LOOKBACK_DAYS = 180;
export const DEFAULT_FILTER = "-category:promotions -category:social";
/** Re-list the lookback window this often, so threads that aged out of it are removed. */
export const FULL_RESYNC_MS = 7 * 24 * 3600_000;
export const DEFAULT_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const CONCURRENCY = 3;
const MAX_RETRY_IDS = 500;

type Gmail = gmail_v1.Gmail;

export interface GmailCursor {
  historyId?: string;
  lookbackDays?: number;
  filter?: string;
  fullSyncedAt?: string;
  /** Thread ids that failed and are retried on the next incremental run. */
  retry?: string[];
}

/** Days of mail to index: Source.config.lookbackDays, else GMAIL_LOOKBACK_DAYS, else 180. */
export function lookbackDaysOf(config: Record<string, unknown>): number {
  for (const value of [config.lookbackDays, process.env.GMAIL_LOOKBACK_DAYS]) {
    const n = Number(value);
    if (value !== undefined && value !== null && value !== "" && Number.isFinite(n) && n >= 1) return Math.min(Math.round(n), 3650);
  }
  return DEFAULT_LOOKBACK_DAYS;
}

/**
 * The Gmail search filter (without the time window). Source.config.query may narrow it; any
 * newer_than/older_than/after/before in it is dropped because the lookback sets the window.
 */
export function filterOf(config: Record<string, unknown>): string {
  const raw = typeof config.query === "string" ? config.query : "";
  const cleaned = raw.replace(/\b(newer_than|older_than|after|before):\S+/gi, " ").replace(/\s+/g, " ").trim();
  return cleaned || DEFAULT_FILTER;
}

export function maxAttachmentBytes(): number {
  const n = Number(process.env.GMAIL_MAX_ATTACHMENT_BYTES);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_ATTACHMENT_BYTES;
}

interface GmailRun {
  gmail: Gmail;
  sourceId: string;
  runId: string;
  mailbox: string;
  access: DocumentAccessInput;
  lookbackDays: number;
  filter: string;
  incremental: boolean;
  failedThreads: Set<string>;
  failures: number;
  skipped: Map<string, number>;
  toDelete: Set<string>;
}

function noteSkip(run: GmailRun, reason: string) {
  run.skipped.set(reason, (run.skipped.get(reason) ?? 0) + 1);
}

function summary(run: GmailRun): ConnectorSyncResult {
  const parts: string[] = [];
  if (run.failures) parts.push(`${run.failures} thread${run.failures === 1 ? "" : "s"} or attachment${run.failures === 1 ? "" : "s"} could not be read and will be retried`);
  const skips = [...run.skipped.entries()].map(([reason, n]) => `${n} attachment${n === 1 ? "" : "s"} ${reason}`);
  if (skips.length) parts.push(`skipped ${skips.join(", ")}`);
  if (!parts.length) return {};
  return { status: run.failures ? "partial" : undefined, error: `${parts.join("; ")}.` };
}

/** Whether a thread with these messages is excluded by the default category filter. */
function excludedByCategory(filter: string, messages: GmailMessage[]): boolean {
  const excluded: string[] = [];
  if (/-category:promotions/i.test(filter)) excluded.push("CATEGORY_PROMOTIONS");
  if (/-category:social/i.test(filter)) excluded.push("CATEGORY_SOCIAL");
  if (!excluded.length) return false;
  return messages.every(m => (m.labelIds ?? []).some(l => excluded.includes(l)));
}

// ── Attachments ───────────────────────────────────────────────────────────────

async function downloadAttachment(run: GmailRun, attachment: GmailAttachment): Promise<Buffer | null> {
  let data: string | null | undefined = attachment.inlineData;
  if (!data && attachment.attachmentId) {
    const res = await googleCall(PRODUCT, () =>
      run.gmail.users.messages.attachments.get({ userId: "me", messageId: attachment.messageId, id: attachment.attachmentId! })
    );
    data = res.data.data;
  }
  return data ? Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64") : null;
}

class SkipAttachment extends Error {}

async function attachmentText(run: GmailRun, attachment: GmailAttachment): Promise<string> {
  const bytes = await downloadAttachment(run, attachment);
  if (!bytes) return "";
  try {
    return await extractText({ data: bytes, mimeType: attachment.mimeType, fileName: attachment.filename, maxBytes: maxAttachmentBytes() });
  } catch (err) {
    if (err instanceof FileTooLargeError || err instanceof UnsupportedFileError) throw err;
    throw new SkipAttachment("that could not be read"); // damaged or password-protected: retrying won't help
  }
}

/** Index a thread's attachments; returns the external ids indexed (so stale ones can be removed). */
async function indexAttachments(
  run: GmailRun,
  threadId: string,
  subject: string,
  url: string,
  messages: GmailMessage[]
): Promise<Set<string>> {
  const present = new Set<string>();
  const limit = maxAttachmentBytes();
  for (const message of messages) {
    for (const attachment of collectAttachments(message)) {
      const kind = fileKind({ mimeType: attachment.mimeType, fileName: attachment.filename });
      if (!kind) continue; // images, calendar invites, archives…
      if (attachment.size > limit) {
        noteSkip(run, `larger than ${formatBytes(limit)}`);
        continue;
      }
      const externalId = attachmentExternalId(threadId, attachment.messageId, attachment.partId);
      const title = `${attachment.filename} (attachment in "${subject}")`;
      const sentAt = attachment.sentAt ? new Date(attachment.sentAt) : null;

      // An attachment never changes, so a stored copy is reused instead of downloading it again.
      const existing = await prisma.document.findUnique({
        where: { sourceId_externalId: { sourceId: run.sourceId, externalId } },
        select: { rawContent: true, indexStatus: true },
      });
      let content: string;
      try {
        content = existing?.indexStatus === "indexed" && existing.rawContent ? existing.rawContent : await attachmentText(run, attachment);
      } catch (err) {
        if (err instanceof GoogleReconnectError) throw err;
        if (err instanceof FileTooLargeError) {
          noteSkip(run, `larger than ${formatBytes(limit)}`);
          continue;
        }
        if (err instanceof UnsupportedFileError) continue;
        if (err instanceof SkipAttachment) {
          noteSkip(run, err.message);
          continue;
        }
        console.warn(`[Gmail] Attachment in thread ${threadId} failed: ${shortError(err)}`);
        run.failures++;
        run.failedThreads.add(threadId);
        if (existing?.rawContent) {
          present.add(externalId);
          await upsertDocument({ runId: run.runId, sourceId: run.sourceId, externalId, title, url, fileType: kind, content: existing.rawContent, sourceUpdatedAt: sentAt }).catch(() => undefined);
        }
        continue;
      }
      if (!content.trim()) continue;

      present.add(externalId);
      await upsertDocument({
        runId: run.runId,
        sourceId: run.sourceId,
        externalId,
        title,
        url,
        fileType: kind,
        content,
        sourceUpdatedAt: sentAt,
        access: run.access,
        metadata: {
          source_type: "gmail",
          document_title: title,
          file_type: kind,
          url,
          thread_id: threadId,
          message_id: attachment.messageId,
          attachment: true,
          filename: attachment.filename,
        },
      });
    }
  }
  return present;
}

// ── Threads ───────────────────────────────────────────────────────────────────

async function removeThread(run: GmailRun, threadId: string) {
  run.toDelete.add(threadId);
  const attachments = await prisma.document.findMany({
    where: { sourceId: run.sourceId, externalId: { startsWith: `${threadId}/att/` } },
    select: { externalId: true },
  });
  attachments.forEach(a => run.toDelete.add(a.externalId));
}

async function indexThread(run: GmailRun, threadId: string): Promise<void> {
  let thread: gmail_v1.Schema$Thread;
  try {
    thread = (await googleCall(PRODUCT, () => run.gmail.users.threads.get({ userId: "me", id: threadId, format: "full" }))).data;
  } catch (err) {
    if (err instanceof GoogleReconnectError) throw err;
    if (errorStatus(err) === 404) {
      await removeThread(run, threadId); // deleted for good
      return;
    }
    console.warn(`[Gmail] Thread ${threadId} failed: ${shortError(err)}`);
    run.failures++;
    run.failedThreads.add(threadId);
    await keepStoredThread(run, threadId);
    return;
  }

  const messages = (thread.messages ?? []).filter(isIndexableMessage) as GmailMessage[];
  const cutoff = Date.now() - run.lookbackDays * 86_400_000;
  const lastAt = Math.max(0, ...messages.map(m => Number(m.internalDate) || 0));
  if (!messages.length || excludedByCategory(run.filter, messages) || (lastAt > 0 && lastAt < cutoff)) {
    // Trashed, spam, only drafts, filtered out, or older than the lookback window.
    if (run.incremental) await removeThread(run, threadId);
    return;
  }

  const doc = buildGmailThreadDocument({ id: threadId, messages }, { mailbox: run.mailbox });
  const subject = extractHeader(messages[0]?.payload?.headers, "Subject") || doc.title;
  if (doc.rawContent.trim().length >= 20) {
    await upsertDocument({
      runId: run.runId,
      sourceId: run.sourceId,
      externalId: threadId,
      title: doc.title,
      url: doc.url,
      fileType: doc.fileType,
      content: doc.rawContent,
      sourceUpdatedAt: doc.updatedAt ? new Date(doc.updatedAt) : null,
      access: run.access,
      metadata: { ...doc.metadata },
    });
  } else if (run.incremental) {
    run.toDelete.add(threadId);
  }

  const present = await indexAttachments(run, threadId, subject, doc.url, messages);
  if (run.incremental) {
    // Attachments of messages that were deleted since the last run.
    const stored = await prisma.document.findMany({
      where: { sourceId: run.sourceId, externalId: { startsWith: `${threadId}/att/` } },
      select: { externalId: true },
    });
    for (const s of stored) if (!present.has(s.externalId)) run.toDelete.add(s.externalId);
  }
}

/** A thread we could not fetch: re-upsert the stored copy so a full run's purge keeps it. */
async function keepStoredThread(run: GmailRun, threadId: string) {
  const stored = await prisma.document.findMany({
    where: { sourceId: run.sourceId, OR: [{ externalId: threadId }, { externalId: { startsWith: `${threadId}/att/` } }] },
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

// ── Full and incremental runs ─────────────────────────────────────────────────

export function threadQuery(lookbackDays: number, filter: string): string {
  return `newer_than:${lookbackDays}d ${filter}`.trim();
}

async function listThreadIds(run: GmailRun): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  const q = threadQuery(run.lookbackDays, run.filter);
  do {
    const res = await googleCall(PRODUCT, () =>
      run.gmail.users.threads.list({ userId: "me", q, maxResults: 500, pageToken, includeSpamTrash: false })
    );
    for (const t of res.data.threads ?? []) if (t.id) ids.push(t.id);
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken);
  return ids;
}

async function fullSync(run: GmailRun, historyId: string | null): Promise<ConnectorSyncResult> {
  const ids = await listThreadIds(run);
  await mapPool(ids, CONCURRENCY, id => indexThread(run, id));
  await purgeUnseen({ runId: run.runId, sourceId: run.sourceId });
  await mergeSyncCursor(run.sourceId, {
    historyId: historyId ?? undefined,
    lookbackDays: run.lookbackDays,
    filter: run.filter,
    fullSyncedAt: new Date().toISOString(),
    retry: [...run.failedThreads].slice(0, MAX_RETRY_IDS),
  });
  return summary(run);
}

class HistoryTooOld extends Error {}

/** Thread ids touched since `startHistoryId`, and the mailbox's current historyId. */
export async function changedThreadIds(gmail: Gmail, startHistoryId: string): Promise<{ threadIds: Set<string>; historyId: string | null }> {
  const threadIds = new Set<string>();
  let historyId: string | null = null;
  let pageToken: string | undefined;
  try {
    do {
      const res = await googleCall(PRODUCT, () =>
        gmail.users.history.list({
          userId: "me",
          startHistoryId,
          pageToken,
          maxResults: 500,
          historyTypes: ["messageAdded", "messageDeleted", "labelAdded", "labelRemoved"],
        })
      );
      for (const h of res.data.history ?? []) {
        const messages = [
          ...(h.messages ?? []),
          ...(h.messagesAdded ?? []).map(x => x.message),
          ...(h.messagesDeleted ?? []).map(x => x.message),
          ...(h.labelsAdded ?? []).map(x => x.message),
          ...(h.labelsRemoved ?? []).map(x => x.message),
        ];
        for (const m of messages) if (m?.threadId) threadIds.add(m.threadId);
      }
      historyId = res.data.historyId ?? historyId;
      pageToken = res.data.nextPageToken ?? undefined;
    } while (pageToken);
  } catch (err) {
    // 404: the start historyId is older than Gmail keeps (roughly a week) or invalid.
    if (errorStatus(err) === 404) throw new HistoryTooOld();
    throw err;
  }
  return { threadIds, historyId };
}

async function incrementalSync(run: GmailRun, cursor: GmailCursor): Promise<ConnectorSyncResult> {
  const { threadIds, historyId } = await changedThreadIds(run.gmail, cursor.historyId!);

  const failedDocs = await prisma.document.findMany({
    where: { sourceId: run.sourceId, indexStatus: "failed" },
    select: { externalId: true },
    take: MAX_RETRY_IDS,
  });
  for (const id of [...(cursor.retry ?? []), ...failedDocs.map(d => threadIdOfExternalId(d.externalId))]) threadIds.add(id);

  await mapPool([...threadIds], CONCURRENCY, id => indexThread(run, id));
  if (run.toDelete.size) await deleteDocuments({ runId: run.runId, sourceId: run.sourceId, externalIds: [...run.toDelete] });
  await mergeSyncCursor(run.sourceId, {
    historyId: historyId ?? cursor.historyId,
    retry: [...run.failedThreads].slice(0, MAX_RETRY_IDS),
  });
  return summary(run);
}

// ── Entry point ───────────────────────────────────────────────────────────────

export const syncGmail: ConnectorSync = async (sourceId: string, ctx: ConnectorSyncContext) => {
  const source = await prisma.source.findUnique({ where: { id: sourceId } });
  if (!source) throw new Error(`Source ${sourceId} not found`);

  const auth = await authorizedGoogleClient(source, PRODUCT);
  const gmail = google.gmail({ version: "v1", auth });
  const config = (source.config && typeof source.config === "object" ? source.config : {}) as Record<string, unknown>;

  // historyId first: anything that arrives while a full listing runs is caught by the next run.
  const profile = (await googleCall(PRODUCT, () => gmail.users.getProfile({ userId: "me" }))).data;
  const mailbox = (profile.emailAddress ?? (typeof config.email === "string" ? config.email : "")).toLowerCase();
  if (!mailbox) throw new Error("Gmail did not return the mailbox address");

  const lookbackDays = lookbackDaysOf(config);
  const filter = filterOf(config);
  const newRun = (incremental: boolean): GmailRun => ({
    gmail,
    sourceId,
    runId: ctx.runId,
    mailbox,
    access: { mode: "restricted", principals: [{ type: "email", id: mailbox }] },
    lookbackDays,
    filter,
    incremental,
    failedThreads: new Set(),
    failures: 0,
    skipped: new Map(),
    toDelete: new Set(),
  });

  const cursor = (source.syncCursor && typeof source.syncCursor === "object" ? source.syncCursor : {}) as GmailCursor;
  const fullSyncedAt = cursor.fullSyncedAt ? Date.parse(cursor.fullSyncedAt) : NaN;
  const fullDue =
    !cursor.historyId ||
    cursor.lookbackDays !== lookbackDays ||
    cursor.filter !== filter ||
    !Number.isFinite(fullSyncedAt) ||
    Date.now() - fullSyncedAt > FULL_RESYNC_MS;

  let result: ConnectorSyncResult | null = null;
  if (!fullDue) {
    try {
      result = await incrementalSync(newRun(true), cursor);
    } catch (err) {
      if (!(err instanceof HistoryTooOld)) throw err;
      console.info(`[Gmail] Source ${sourceId}: history too old, running a full sync.`);
    }
  }
  result ??= await fullSync(newRun(false), profile.historyId ?? null);

  // Push (Pub/Sub users.watch) when GMAIL_PUBSUB_TOPIC is set; webhook runs carry a { provider:
  // "gmail", historyId } hint and read the change feed like any incremental run. Never throws.
  await ensureGmailWatch(gmail, source, mailbox);
  return result;
};
