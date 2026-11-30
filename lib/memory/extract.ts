/**
 * Automatic organisational memory (AI-09): decisions, facts, risks and commitments pulled out of new
 * or changed documents across the whole workspace.
 *
 * Per changed document (the source.synced handler passes only documents whose indexedAt moved):
 *   1. budget: stop when the workspace's monthly memory cap or LLM budget is reached (./budget.ts);
 *   2. classify with the small model: is there anything worth remembering? (most chat noise is not);
 *   3. extract with the main model: typed items with a topic, date and confidence;
 *   4. clean (parseExtraction): drop low-confidence items, secrets, overlong text, extra facts;
 *   5. reconcile with what this document said before: unchanged items keep their id (and their
 *      supersede links), changed ones are updated, items it no longer says are removed;
 *   6. embed new and changed items (vector(1536), HNSW in prisma/sql/080_memory.sql);
 *   7. supersede: a decision on the same topic (topic match, or embedding similarity >= 0.86) from
 *      another document is compared by date; the older one is marked `superseded` and points at the
 *      newer one, so the Memory page can show the decision history per topic;
 *   8. emit `memory.created` for each new item.
 * Hand-written memories (authorId set) are never touched here.
 *
 * People's corrections win (memory governance, lib/memory/edits.ts): a row with `editedAt` set is never
 * updated, removed or superseded by extraction. It still "uses up" the item it came from (matched by its
 * hidden origin key, title, topic or embedding), so the uncorrected version is not added back next to it.
 * Sources and documents an admin turned off (Source.config memoryExtraction / memoryExtractionOffDocuments,
 * see ./types.ts) are skipped before any model call.
 */
import { createHash } from "crypto";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { emitEvent } from "@/lib/events";
import { EmbeddingConfigError, generateEmbeddings, isEmbeddingConfigured, toVectorLiteral } from "@/lib/embeddings";
import { aiAllowance } from "./budget";
import { CLASSIFIER_MODEL, MAIN_MODEL, structuredCall, untrustedBlock } from "./llm";
import { isExtractionOff, memoryTopic, MEMORY_TYPES, normalizeTitle, normalizeTopic, originKeyOf, withTopic, type MemoryType } from "./types";
import { originKey } from "./edits";

const CLASSIFY_CHARS = 6_000;
/** The main model reads up to this much of a document (about 15k tokens). */
const EXTRACT_CHARS = 60_000;
const MIN_CHARS = 40;
const MAX_ITEMS = 10;
const MAX_FACTS = 3;
const MIN_CONFIDENCE = 0.5;
/** Same item said again by the same document. */
const SAME_ITEM_SIMILARITY = 0.92;
/** Two decisions about the same thing. */
export const SUPERSEDE_SIMILARITY = 0.86;
const SECRET_RE = /(password|passcode|credential|api[ _-]?key|secret|token|private key|login details)/i;

export interface ExtractedItem {
  type: MemoryType;
  title: string;
  detail: string;
  topic: string | null;
  date: string | null;
  confidence: number;
}

// ── Prompts and schemas ──────────────────────────────────────────────────────

const ClassifySchema = z.object({
  worthRemembering: z.boolean(),
  kinds: z.array(z.enum(MEMORY_TYPES)),
});

const ExtractSchema = z.object({
  items: z.array(
    z.object({
      type: z.enum(MEMORY_TYPES),
      title: z.string(),
      detail: z.string(),
      topic: z.string(),
      date: z.string().nullable(),
      confidence: z.number(),
    })
  ),
});

const CLASSIFY_SYSTEM = `You triage documents for a company's long-term memory.
Answer whether the document records anything worth remembering months from now: a decision, a lasting fact
(owner, architecture, constraint, customer), a risk or blocker, a commitment (someone promised something), a
milestone or an open question. Greetings, chit-chat, notifications, logs and routine status pings are not.`;

const EXTRACT_SYSTEM = `You extract organisational memory from one document of a company knowledge base.
Return only items that will still matter in a few months.

Types:
- decision: something decided or chosen, with the reason if given. A deliberate change (chose, switched, dropped, replaced) is a decision.
- fact: a lasting fact a new team member must know (owner, architecture, constraint, customer). At most ${MAX_FACTS}.
- risk: a problem, blocker or concern that could hurt the work.
- commitment: someone committed to deliver something, ideally with a date. Name who.
- milestone: a release, launch, deadline or completed phase.
- question: an open question that is still unanswered.

Rules:
- At most ${MAX_ITEMS} items. Fewer, more useful items beat many small ones.
- topic: 1-4 words naming WHAT the item is about, reusable across documents ("pricing model", "auth provider", "q3 launch date"). Two decisions about the same thing must get the same topic.
- title: under 90 characters, plain words, no trailing full stop. detail: one or two sentences; name who decided or said it when the text says so.
- date: when it happened or is due (YYYY-MM-DD) if the text says, otherwise null.
- confidence: 0-1, how sure you are the item is correct and stated in the text.
- Never record passwords, keys, tokens or other secrets, even if the text contains them. Skip links, ticket numbers on their own, setup steps and test plans.
- If nothing qualifies, return {"items": []}.`;

// ── Pure helpers (tested) ────────────────────────────────────────────────────

/** Validates and trims what the model returned. Never trusts its shape. */
export function parseExtraction(raw: unknown): ExtractedItem[] {
  const items = (raw as { items?: unknown })?.items;
  if (!Array.isArray(items)) return [];
  let facts = 0;
  const out: ExtractedItem[] = [];
  for (const entry of items) {
    if (out.length >= MAX_ITEMS) break;
    const i = (entry ?? {}) as Record<string, unknown>;
    if (!MEMORY_TYPES.includes(i.type as MemoryType)) continue;
    const title = typeof i.title === "string" ? i.title.replace(/\s+/g, " ").trim().replace(/\.$/, "").slice(0, 140) : "";
    if (!title) continue;
    const detail = typeof i.detail === "string" ? i.detail.trim().slice(0, 600) : "";
    const confidence = Math.max(0, Math.min(1, Number(i.confidence)));
    if (!Number.isFinite(confidence) || confidence < MIN_CONFIDENCE) continue;
    if (SECRET_RE.test(title) || SECRET_RE.test(detail)) continue;
    if (i.type === "fact" && ++facts > MAX_FACTS) continue;
    const date = typeof i.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(i.date) && !Number.isNaN(Date.parse(i.date)) ? i.date : null;
    out.push({
      type: i.type as MemoryType,
      title,
      detail,
      topic: normalizeTopic(typeof i.topic === "string" ? i.topic : null) ?? normalizeTopic(title.split(/\s+/).slice(0, 4).join(" ")),
      date,
      confidence,
    });
  }
  return dedupeItems(out);
}

/** Within one document: the same item twice (same type and title, or a second decision on one topic) keeps the surer one. */
export function dedupeItems(items: ExtractedItem[]): ExtractedItem[] {
  const byKey = new Map<string, ExtractedItem>();
  for (const item of items) {
    const keys = [`${item.type}|t|${normalizeTitle(item.title)}`];
    if (item.type === "decision" && item.topic) keys.push(`decision|topic|${item.topic}`);
    const prevKey = keys.find((k) => byKey.has(k));
    const prev = prevKey ? byKey.get(prevKey)! : null;
    if (prev && prev.confidence >= item.confidence) continue;
    if (prev) for (const [k, v] of byKey) if (v === prev) byKey.delete(k);
    for (const k of keys) byKey.set(k, item);
  }
  return [...new Set(byKey.values())];
}

export function cosine(a: number[] | null | undefined, b: number[] | null | undefined): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export interface ExistingMemory {
  id: string;
  type: string | null;
  title: string;
  content: string;
  badges: unknown;
  /** OrgMemory.topic (older rows may only have the topic badge). */
  topic?: string | null;
  embedding: number[] | null;
  /** A person corrected it (editedAt set): never changed or removed by extraction. */
  edited?: boolean;
}

export interface ReconcilePlan {
  keep: Array<{ id: string; item: ExtractedItem; changed: boolean }>;
  create: ExtractedItem[];
  remove: string[];
}

/**
 * What to do with a document's previous memories given what it says now. Corrected (edited) rows are
 * matched like the others, plus by their origin key, but are never changed or removed.
 */
export function planReconcile(existing: ExistingMemory[], items: ExtractedItem[], vectors: Array<number[] | null>): ReconcilePlan {
  const free = new Set(existing.map((e) => e.id));
  const plan: ReconcilePlan = { keep: [], create: [], remove: [] };
  items.forEach((item, idx) => {
    const key = originKey(item.type, item.title);
    const match = existing.find(
      (e) =>
        free.has(e.id) &&
        ((e.edited === true && originKeyOf(e.badges) === key) ||
          (e.type === item.type &&
            (normalizeTitle(e.title) === normalizeTitle(item.title) ||
              (item.type === "decision" && item.topic !== null && memoryTopic(e) === item.topic) ||
              cosine(e.embedding, vectors[idx]) >= SAME_ITEM_SIMILARITY)))
    );
    if (!match) {
      plan.create.push(item);
      return;
    }
    free.delete(match.id);
    const changed =
      !match.edited &&
      (match.title !== item.title || match.content !== (item.detail || item.title) || memoryTopic(match) !== item.topic);
    plan.keep.push({ id: match.id, item, changed });
  });
  // A corrected memory stays even when the document no longer says it.
  plan.remove = [...free].filter((id) => !existing.find((e) => e.id === id)?.edited);
  return plan;
}

/** Which of two decisions on one topic wins: the one that happened later (ties: the one recorded later). */
export function newerOf<T extends { occurredAt: Date | null; createdAt: Date }>(a: T, b: T): T {
  const ta = (a.occurredAt ?? a.createdAt).getTime();
  const tb = (b.occurredAt ?? b.createdAt).getTime();
  if (ta !== tb) return ta > tb ? a : b;
  return a.createdAt.getTime() >= b.createdAt.getTime() ? a : b;
}

export function contentHash(doc: { contentHash: string | null; rawContent: string | null }): string {
  return doc.contentHash ?? createHash("md5").update(doc.rawContent ?? "").digest("hex");
}

// ── Database work ────────────────────────────────────────────────────────────

export interface ExtractStats {
  processed: number;
  skipped: number;
  created: number;
  updated: number;
  removed: number;
  superseded: number;
  failed: number;
  /** Set when the run stopped early because of the budget. */
  stoppedReason: string | null;
  /** Documents not reached (budget or limit). */
  remaining: string[];
}

function excerpt(text: string, max: number): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  return `${text.slice(0, half)}\n[…]\n${text.slice(-half)}`;
}

async function loadExisting(documentId: string): Promise<ExistingMemory[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string; type: string | null; title: string; content: string; badges: unknown; topic: string | null; embedding: string | null; edited: boolean }>>`
    SELECT id, type, title, content, badges, topic, embedding::text AS embedding, (edited_at IS NOT NULL) AS edited
    FROM org_memories WHERE source_document_id = ${documentId}::uuid AND author_id IS NULL`;
  return rows.map((r) => ({ ...r, embedding: r.embedding ? (JSON.parse(r.embedding) as number[]) : null }));
}

async function embedItems(workspaceId: string, items: ExtractedItem[]): Promise<Array<number[] | null>> {
  if (items.length === 0 || !isEmbeddingConfigured()) return items.map(() => null);
  try {
    return await generateEmbeddings(
      items.map((i) => `${i.type}: ${i.title}. ${i.detail}`),
      { workspaceId, feature: "memory" }
    );
  } catch (err) {
    if (err instanceof EmbeddingConfigError) return items.map(() => null);
    throw err;
  }
}

async function setEmbedding(id: string, vector: number[] | null) {
  if (!vector) return;
  await prisma.$executeRaw`UPDATE org_memories SET embedding = ${toVectorLiteral(vector)}::vector WHERE id = ${id}::uuid`;
}

/**
 * Marks older decisions on the same topic as superseded by `memoryId` (or `memoryId` itself when a
 * newer one already exists). Returns how many rows changed status. Rows a person corrected
 * (editedAt set) are never marked superseded here.
 */
export async function applySupersede(memoryId: string, vector: number[] | null): Promise<number> {
  const me = await prisma.orgMemory.findUnique({
    where: { id: memoryId },
    select: { id: true, workspaceId: true, type: true, badges: true, topic: true, projectId: true, sourceDocumentId: true, occurredAt: true, createdAt: true, status: true, visibility: true, editedAt: true },
  });
  // Private memories never change what others see.
  if (!me || me.type !== "decision" || me.status === "archived" || me.visibility === "private") return 0;
  const topic = memoryTopic(me);
  const vec = vector ? toVectorLiteral(vector) : null;

  const candidates = await prisma.$queryRaw<Array<{ id: string; occurred_at: Date | null; created_at: Date; project_id: string | null }>>`
    SELECT m.id, m.occurred_at, m.created_at, m.project_id
    FROM org_memories m
    WHERE m.workspace_id = ${me.workspaceId}::uuid
      AND m.id <> ${me.id}::uuid
      AND m.type = 'decision'
      AND m.status = 'active'
      AND m.visibility <> 'private'
      AND m.edited_at IS NULL
      AND (m.source_document_id IS DISTINCT FROM ${me.sourceDocumentId}::uuid OR m.source_document_id IS NULL)
      AND (
        ${topic ? Prisma.sql`m.topic = ${topic}` : Prisma.sql`FALSE`}
        OR ${vec ? Prisma.sql`(m.embedding IS NOT NULL AND 1 - (m.embedding <=> ${vec}::vector) >= ${SUPERSEDE_SIMILARITY})` : Prisma.sql`FALSE`}
      )
    LIMIT 20`;

  let changed = 0;
  for (const c of candidates) {
    // Decisions of two different projects are not about the same thing.
    if (me.projectId && c.project_id && me.projectId !== c.project_id) continue;
    const other = { id: c.id, occurredAt: c.occurred_at, createdAt: c.created_at };
    const winner = newerOf({ id: me.id, occurredAt: me.occurredAt, createdAt: me.createdAt }, other);
    if (winner.id === me.id) {
      const r = await prisma.orgMemory.updateMany({
        where: { id: c.id, status: "active", editedAt: null },
        data: { status: "superseded", supersededBy: me.id, updatedAt: new Date() },
      });
      changed += r.count;
    } else {
      // A corrected decision is never replaced automatically: it stays in force next to the newer one.
      if (me.editedAt) break;
      const r = await prisma.orgMemory.updateMany({
        where: { id: me.id, status: "active", editedAt: null },
        data: { status: "superseded", supersededBy: c.id, updatedAt: new Date() },
      });
      changed += r.count;
      break;
    }
  }
  return changed;
}

interface DocRow {
  id: string;
  workspaceId: string;
  title: string;
  rawContent: string | null;
  contentHash: string | null;
  updatedAt: Date;
  sourceUpdatedAt: Date | null;
  source: { name: string; type: string; config: unknown };
  projects: Array<{ projectId: string; confidence: number }>;
}

async function extractOne(doc: DocRow, stats: ExtractStats) {
  const text = doc.rawContent ?? "";
  const hash = contentHash(doc);
  const markProjects = () =>
    doc.projects.length
      ? prisma.documentProject.updateMany({ where: { documentId: doc.id, status: "confirmed" }, data: { extractedHash: hash } })
      : Promise.resolve();

  let items: ExtractedItem[] = [];
  if (text.trim().length >= MIN_CHARS) {
    const attrs = { title: doc.title, tool: doc.source.type, updated: (doc.sourceUpdatedAt ?? doc.updatedAt).toISOString().slice(0, 10) };
    const triage = await structuredCall({
      workspaceId: doc.workspaceId,
      feature: "memory",
      model: CLASSIFIER_MODEL,
      system: CLASSIFY_SYSTEM,
      user: untrustedBlock("document", attrs, excerpt(text, CLASSIFY_CHARS)),
      schema: ClassifySchema,
      maxTokens: 1000,
    });
    if (triage?.worthRemembering) {
      const raw = await structuredCall({
        workspaceId: doc.workspaceId,
        feature: "memory",
        model: MAIN_MODEL,
        system: EXTRACT_SYSTEM,
        user: untrustedBlock("document", attrs, excerpt(text, EXTRACT_CHARS)),
        schema: ExtractSchema,
        maxTokens: 8000,
      });
      items = parseExtraction(raw);
    }
  }

  const existing = await loadExisting(doc.id);
  if (items.length === 0 && existing.length === 0) {
    stats.skipped++;
    await markProjects();
    return;
  }

  const vectors = await embedItems(doc.workspaceId, items);
  const plan = planReconcile(existing, items, vectors);
  const projectId = [...doc.projects].sort((a, b) => b.confidence - a.confidence)[0]?.projectId ?? null;
  const occurred = (item: ExtractedItem) => (item.date ? new Date(`${item.date}T00:00:00Z`) : doc.sourceUpdatedAt ?? doc.updatedAt);
  const vectorOf = (item: ExtractedItem) => vectors[items.indexOf(item)] ?? null;

  if (plan.remove.length) {
    // Decisions the removed items had superseded become active again. A corrected row keeps the status a
    // person gave it; only its link to the removed row goes.
    await prisma.orgMemory.updateMany({ where: { supersededBy: { in: plan.remove }, editedAt: null }, data: { status: "active", supersededBy: null } });
    await prisma.orgMemory.updateMany({ where: { supersededBy: { in: plan.remove } }, data: { supersededBy: null } });
    await prisma.orgMemory.deleteMany({ where: { id: { in: plan.remove }, authorId: null, editedAt: null } });
    stats.removed += plan.remove.length;
  }

  const touched: Array<{ id: string; vector: number[] | null }> = [];
  for (const k of plan.keep) {
    if (!k.changed) continue;
    const r = await prisma.orgMemory.updateMany({
      // editedAt: a person may have corrected it while the model was running.
      where: { id: k.id, editedAt: null },
      data: {
        title: k.item.title,
        content: k.item.detail || k.item.title,
        badges: withTopic([k.item.type], k.item.topic),
        topic: k.item.topic,
        confidence: k.item.confidence,
        occurredAt: occurred(k.item),
        projectId,
        updatedAt: new Date(),
      },
    });
    if (r.count === 0) continue;
    await setEmbedding(k.id, vectorOf(k.item));
    touched.push({ id: k.id, vector: vectorOf(k.item) });
    stats.updated++;
  }

  const created: Array<{ id: string; type: string; vector: number[] | null }> = [];
  for (const item of plan.create) {
    const row = await prisma.orgMemory.create({
      data: {
        workspaceId: doc.workspaceId,
        projectId,
        type: item.type,
        category: item.type,
        title: item.title,
        content: item.detail || item.title,
        badges: withTopic([item.type], item.topic),
        topic: item.topic,
        sourceName: doc.source.name,
        sourceDocumentId: doc.id,
        occurredAt: occurred(item),
        confidence: item.confidence,
        status: "active",
        visibility: "workspace",
      },
      select: { id: true },
    });
    await setEmbedding(row.id, vectorOf(item));
    created.push({ id: row.id, type: item.type, vector: vectorOf(item) });
    stats.created++;
  }

  for (const m of [...touched, ...created]) stats.superseded += await applySupersede(m.id, m.vector);
  await markProjects();
  for (const m of created) {
    await emitEvent("memory.created", { memoryId: m.id, category: m.type, projectId }, { workspaceId: doc.workspaceId });
  }
}

/**
 * Extracts memory from these documents (ids outside the workspace are ignored). Stops at `limit`
 * documents or when the budget runs out; the rest come back in `remaining`.
 */
export async function extractMemoriesForDocuments(workspaceId: string, documentIds: string[], options: { limit?: number } = {}): Promise<ExtractStats> {
  const stats: ExtractStats = { processed: 0, skipped: 0, created: 0, updated: 0, removed: 0, superseded: 0, failed: 0, stoppedReason: null, remaining: [] };
  const ids = [...new Set(documentIds)];
  const limit = options.limit ?? 25;

  for (let i = 0; i < ids.length; i++) {
    if (stats.processed >= limit) {
      stats.remaining = ids.slice(i);
      stats.stoppedReason = stats.stoppedReason ?? "limit";
      break;
    }
    const allowance = await aiAllowance(workspaceId, "memory");
    if (!allowance.allowed) {
      stats.stoppedReason = allowance.reason;
      stats.remaining = ids.slice(i);
      break;
    }
    const doc = await prisma.document.findFirst({
      where: { id: ids[i], workspaceId },
      select: {
        id: true, workspaceId: true, title: true, rawContent: true, contentHash: true, updatedAt: true, sourceUpdatedAt: true,
        source: { select: { name: true, type: true, config: true } },
        projects: { where: { status: "confirmed" }, select: { projectId: true, confidence: true } },
      },
    });
    if (!doc) continue;
    // An admin turned learning off for this source or document: no model call, nothing changes.
    if (isExtractionOff(doc.source.config, doc.id)) {
      stats.skipped++;
      // Mark it read for project backlogs, or a project's "Update memory" batch would keep picking it.
      if (doc.projects.length) {
        await prisma.documentProject.updateMany({ where: { documentId: doc.id, status: "confirmed" }, data: { extractedHash: contentHash(doc) } });
      }
      continue;
    }
    stats.processed++;
    try {
      await extractOne(doc, stats);
    } catch (err) {
      stats.failed++;
      console.error("[memory] extraction failed for a document:", err instanceof Error ? err.message : "error");
    }
  }
  return stats;
}
