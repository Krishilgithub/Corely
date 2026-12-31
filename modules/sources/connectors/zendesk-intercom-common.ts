/**
 * Helpers shared by the support and messaging connectors (Zendesk, Intercom, WhatsApp Business):
 * HTML → text, per-message chunks, run time budgets, access fingerprints and ExternalIdentity rows.
 */
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import type { ChunkInput, DocumentAccessInput } from "@/modules/sources/pipeline";

/** Default wall-clock budget of one sync run (a Vercel function has 300 s). */
export const DEFAULT_BUDGET_MS = 200_000;
/** First sync reads this far back (tickets, conversations). SUPPORT_BACKFILL_DAYS overrides it. */
export const DEFAULT_BACKFILL_DAYS = 365;
/** Longest piece of one message kept in a single chunk; longer messages are split. */
const MAX_CHUNK_CHARS = 1800;

export class OutOfTime extends Error {
  constructor() {
    super("Sync time budget reached");
    this.name = "OutOfTime";
  }
}

export function budgetMs(override?: number): number {
  return override ?? (Number(process.env.CONNECTOR_SYNC_BUDGET_MS) || DEFAULT_BUDGET_MS);
}

export function backfillDays(): number {
  const n = Number(process.env.SUPPORT_BACKFILL_DAYS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_BACKFILL_DAYS;
}

/** A clock that throws OutOfTime once the budget is spent. */
export function deadline(ms: number, now: () => number = Date.now): () => void {
  const end = now() + ms;
  return () => {
    if (now() > end) throw new OutOfTime();
  };
}

const ENTITIES: Record<string, string> = { nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'", amp: "&", "#39": "'" };

/** Plain text from the HTML help-desk tools store (articles, Intercom message bodies). */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return "";
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
      const text = label.replace(/<[^>]+>/g, "").trim();
      return text && text !== href ? `${text} (${href})` : href;
    })
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>|<\/(p|div|h[1-6]|li|tr|blockquote|pre|ul|ol|table)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+|#39);/gi, (m, name: string) => {
      const lower = name.toLowerCase();
      if (ENTITIES[lower]) return ENTITIES[lower];
      if (lower.startsWith("#x")) return String.fromCodePoint(parseInt(lower.slice(2), 16) || 32);
      if (lower.startsWith("#")) return String.fromCodePoint(Number(lower.slice(1)) || 32);
      return m;
    })
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Split text into pieces of at most `max` characters, preferring paragraph, line and sentence breaks. */
export function splitText(text: string, max = MAX_CHUNK_CHARS): string[] {
  const clean = text.trim();
  if (clean.length <= max) return clean ? [clean] : [];
  const out: string[] = [];
  let rest = clean;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const cut = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"), window.lastIndexOf(". "), window.lastIndexOf(" "));
    const at = cut > max * 0.5 ? cut + 1 : max;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * One message (a ticket comment, a conversation part, a WhatsApp message) as chunks with its own
 * time (AI-13). `prefix` gives each chunk its context (who/where/when) so the embedding has it too.
 */
export function messageChunks(input: {
  prefix: string;
  body: string;
  at: Date | null;
  metadata?: Record<string, unknown>;
}): ChunkInput[] {
  const parts = splitText(input.body);
  return parts.map((part, i) => ({
    content: `${input.prefix}${parts.length > 1 ? ` (part ${i + 1}/${parts.length})` : ""}\n${part}`,
    sourceUpdatedAt: input.at,
    metadata: { ...(input.metadata ?? {}), ...(parts.length > 1 ? { part: i } : {}) },
  }));
}

/** "2026-11-30 14:05 UTC" */
export function formatStamp(date: Date | null | undefined): string {
  if (!date || Number.isNaN(date.getTime())) return "unknown time";
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function fromUnix(seconds: number | string | null | undefined): Date | null {
  const n = typeof seconds === "string" ? Number(seconds) : seconds;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? new Date(n * 1000) : null;
}

export function accessFingerprint(a: DocumentAccessInput): string {
  const ids = (a.principals ?? []).map(p => `${p.type}:${p.provider ?? ""}:${p.id}`).sort();
  return createHash("sha256").update(`${a.mode}\u0000${ids.join("\u0001")}`).digest("hex").slice(0, 32);
}

/** Record who connected a tool, so restricted documents can be matched to their Noviant account. */
export async function recordExternalIdentity(userId: string, provider: string, externalId: string | number | null | undefined, email?: string | null): Promise<void> {
  if (externalId === null || externalId === undefined || externalId === "") return;
  const id = String(externalId);
  const lower = email?.trim().toLowerCase() || null;
  await prisma.externalIdentity.upsert({
    where: { provider_externalId: { provider, externalId: id } },
    create: { userId, provider, externalId: id, email: lower },
    update: { userId, ...(lower ? { email: lower } : {}) },
  });
}

/** Documents of a source keyed by external id, for freshness checks and deletions. */
export interface ExistingDoc {
  id: string;
  sourceUpdatedAt: Date | null;
  indexStatus: string;
  fileType: string | null;
}

export async function loadExisting(sourceId: string): Promise<Map<string, ExistingDoc>> {
  const docs = await prisma.document.findMany({
    where: { sourceId },
    select: { id: true, externalId: true, sourceUpdatedAt: true, indexStatus: true, fileType: true },
  });
  return new Map(docs.map(d => [d.externalId, d]));
}

/** True when the stored document is indexed and was last written from this exact version. */
export function isFresh(existing: Map<string, ExistingDoc>, externalId: string, updatedAt: Date | null): boolean {
  const d = existing.get(externalId);
  return Boolean(d && updatedAt && d.indexStatus === "indexed" && d.sourceUpdatedAt && d.sourceUpdatedAt.getTime() === updatedAt.getTime());
}

/** Queue the next sync shortly after this one ends (large backfills, leftover webhook messages). */
export async function continueLater(source: { id: string; workspaceId: string }): Promise<void> {
  const { scheduleSupportContinuation } = await import("@/lib/jobs/register/support-messaging");
  await scheduleSupportContinuation(source);
}
