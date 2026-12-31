/**
 * Proactive content insights (AI-05). Run by the `insights.generate` job: after syncs (debounced per
 * workspace) and nightly.
 *
 * ACL decision: insights are WORKSPACE-WIDE and are generated only from content everyone in the
 * workspace may read (sources shared with everyone, documents not restricted in their tool, memories
 * that are not private and come from such documents or were written by a person). There is no
 * per-user insight table, and computing insights per person would multiply the cost by the head
 * count. Listing re-checks evidence against each viewer's access anyway (./store.ts).
 *
 * Two kinds of input:
 *  1. Deterministic stale-knowledge checks (no model): documents answers keep citing that have not
 *     changed in N days, and superseded decisions whose documents answers still cite.
 *  2. One main-model call over recent memory (risks, questions, commitments, decisions, milestones)
 *     and recently changed documents: blockers and risks mentioned across tools, decisions that
 *     contradict earlier ones, project health signals. Every insight must cite numbered items; quotes
 *     are kept only when they really appear in the cited item.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { aiAllowance } from "@/lib/memory/budget";
import { everyoneDocumentWhere, everyoneMemoryWhere, everyoneSourceIds } from "@/lib/memory/access";
import { MAIN_MODEL, structuredCall, untrustedBlock } from "@/lib/memory/llm";
import { memoryTopic } from "@/lib/memory/types";
import {
  fingerprintFor,
  fingerprintFromEvidence,
  INSIGHT_SEVERITIES,
  upsertInsights,
  type Evidence,
  type InsightDraft,
  type InsightSeverity,
} from "./store";

const DAY = 86_400_000;
export const DEFAULT_STALE_DAYS = 90;
const CITE_WINDOW_DAYS = 30;
const MIN_CITES = 3;

export function staleDaysFor(settings: unknown, env: Record<string, string | undefined> = process.env): number {
  const s = settings && typeof settings === "object" && !Array.isArray(settings) ? (settings as Record<string, unknown>).staleKnowledgeDays : undefined;
  for (const v of [s, env.STALE_KNOWLEDGE_DAYS]) {
    const n = Number(v);
    if (Number.isFinite(n) && n >= 7 && n <= 3650) return Math.round(n);
  }
  return DEFAULT_STALE_DAYS;
}

// ── Stale knowledge ──────────────────────────────────────────────────────────

/** How often each document was cited by answers since `since`. */
export async function citationCounts(workspaceId: string, since: Date): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<Array<{ document_id: string; n: bigint }>>`
    SELECT e->>'documentId' AS document_id, COUNT(*) AS n
    FROM chat_messages m
    JOIN chat_sessions s ON s.id = m.session_id
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(m.sources) = 'array' THEN m.sources ELSE '[]'::jsonb END) e
    WHERE s.workspace_id = ${workspaceId}::uuid
      AND m.sender = 'corely'
      AND m.created_at >= ${since}
      AND COALESCE(e->>'cited', 'true') = 'true'
      AND e->>'documentId' ~ '^[0-9a-fA-F-]{36}$'
    GROUP BY 1`;
  return new Map(rows.map((r) => [r.document_id, Number(r.n)]));
}

export async function findStaleKnowledge(workspaceId: string, sourceIds: string[], now = new Date()): Promise<InsightDraft[]> {
  const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  const staleDays = staleDaysFor(ws?.settings);
  const cites = await citationCounts(workspaceId, new Date(now.getTime() - CITE_WINDOW_DAYS * DAY));
  const drafts: InsightDraft[] = [];

  const hot = [...cites.entries()].filter(([, n]) => n >= MIN_CITES).map(([id]) => id);
  if (hot.length) {
    const cutoff = new Date(now.getTime() - staleDays * DAY);
    const docs = await prisma.document.findMany({
      where: { AND: [everyoneDocumentWhere(workspaceId, sourceIds), { id: { in: hot } }] },
      select: { id: true, title: true, url: true, sourceUpdatedAt: true, indexedAt: true, updatedAt: true, source: { select: { name: true } } },
    });
    for (const d of docs) {
      // updatedAt moves on every sync (descriptive fields); the tool's own time or the last content change is what counts.
      const changed = d.sourceUpdatedAt ?? d.indexedAt ?? d.updatedAt;
      if (changed >= cutoff) continue;
      const n = cites.get(d.id) ?? 0;
      const days = Math.floor((now.getTime() - changed.getTime()) / DAY);
      drafts.push({
        kind: "stale",
        title: `"${d.title.slice(0, 120)}" is cited often but hasn't changed in ${days} days`,
        body: `Answers cited this ${d.source.name} document ${n} times in the last ${CITE_WINDOW_DAYS} days, but it was last updated ${days} days ago. Check that it is still correct, or update it so answers stay current.`,
        severity: n >= 10 ? "high" : "medium",
        evidence: [{ documentId: d.id, title: d.title, url: d.url }],
        fingerprint: fingerprintFor("stale", [`doc:${d.id}`]),
      });
    }
  }

  // Superseded decisions whose documents answers still cite.
  const superseded = await prisma.orgMemory.findMany({
    where: {
      AND: [everyoneMemoryWhere(workspaceId, sourceIds), { type: "decision", status: "superseded", supersededBy: { not: null }, sourceDocumentId: { in: [...cites.keys()] } }],
    },
    take: 50,
    select: { id: true, title: true, supersededBy: true, projectId: true, badges: true, topic: true, sourceDocument: { select: { id: true, title: true, url: true } } },
  });
  if (superseded.length) {
    const newer = await prisma.orgMemory.findMany({
      where: { AND: [everyoneMemoryWhere(workspaceId, sourceIds), { id: { in: superseded.map((m) => m.supersededBy!) } }] },
      select: { id: true, title: true, sourceDocument: { select: { id: true, title: true, url: true } } },
    });
    const byId = new Map(newer.map((m) => [m.id, m]));
    for (const old of superseded) {
      const next = byId.get(old.supersededBy!);
      if (!next || !old.sourceDocument) continue;
      const topic = memoryTopic(old);
      drafts.push({
        kind: "stale",
        title: `Answers still cite an outdated decision${topic ? ` on ${topic}` : ""}`,
        body: `"${old.title}" was replaced by "${next.title}", but answers in the last ${CITE_WINDOW_DAYS} days still cite "${old.sourceDocument.title}". Update that document or mark it as outdated.`,
        severity: "medium",
        projectId: old.projectId,
        evidence: [
          { documentId: old.sourceDocument.id, title: old.sourceDocument.title, url: old.sourceDocument.url, quote: old.title },
          next.sourceDocument
            ? { documentId: next.sourceDocument.id, title: next.sourceDocument.title, url: next.sourceDocument.url, quote: next.title }
            : { memoryId: next.id, title: next.title },
        ],
        fingerprint: fingerprintFor("stale", [`superseded:${old.id}`]),
      });
    }
  }
  return drafts;
}

// ── Model insights ───────────────────────────────────────────────────────────

const ModelSchema = z.object({
  insights: z.array(
    z.object({
      kind: z.enum(["blocker", "risk", "contradiction", "decision", "trend"]),
      title: z.string(),
      body: z.string(),
      severity: z.enum(INSIGHT_SEVERITIES),
      evidence: z.array(z.object({ ref: z.string(), quote: z.string().nullable() })),
    })
  ),
});

const SYSTEM = `You are Noviant's analyst. From a company's recent memory items (M#) and recently changed documents (D#), surface what a busy team lead must know and would not see on their own:
- blocker: something is blocked or stuck, or waiting on someone (mentioned anywhere, across tools);
- risk: a risk or concern that threatens a project, a deadline or a customer;
- contradiction: a decision or statement that conflicts with an earlier one (cite both);
- decision: an important new decision that changes plans;
- trend: a recurring problem that shows up in several items.
Rules:
- At most 8 insights, most important first. Skip anything routine or already resolved.
- Every insight MUST cite at least one item by its ref (e.g. "M3", "D1"); cite every item it relies on. quote: a short exact phrase copied from that item, or null.
- title under 100 characters; body 1-3 sentences saying why it matters and who/what is affected.
- severity: critical (blocks a launch, customer or security issue), high, medium, low.
- If nothing qualifies, return {"insights": []}.`;

interface Item {
  ref: string;
  text: string;
  evidence: Evidence;
  projectIds: string[];
  /** The wrapped prompt text for this item. */
  block?: string;
}

/** Pure: turns the model's answer into drafts, keeping only insights with valid evidence. Tested. */
export function draftsFromModel(raw: unknown, items: Item[]): InsightDraft[] {
  const parsed = ModelSchema.safeParse(raw);
  if (!parsed.success) return [];
  const byRef = new Map(items.map((i) => [i.ref.toUpperCase(), i]));
  const squash = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const drafts: InsightDraft[] = [];
  for (const ins of parsed.data.insights.slice(0, 8)) {
    const evidence: Evidence[] = [];
    const projects = new Map<string, number>();
    for (const e of ins.evidence) {
      const item = byRef.get(e.ref.trim().toUpperCase());
      if (!item || evidence.some((x) => x.documentId === item.evidence.documentId && x.memoryId === item.evidence.memoryId)) continue;
      const quote = e.quote && e.quote.trim().length >= 4 && squash(item.text).includes(squash(e.quote)) ? e.quote.trim().slice(0, 240) : null;
      evidence.push({ ...item.evidence, quote });
      item.projectIds.forEach((p) => projects.set(p, (projects.get(p) ?? 0) + 1));
    }
    const title = ins.title.replace(/\s+/g, " ").trim();
    if (evidence.length === 0 || !title) continue;
    const projectId = [...projects.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    drafts.push({
      kind: ins.kind,
      title: title.slice(0, 200),
      body: ins.body.trim().slice(0, 1200),
      severity: ins.severity as InsightSeverity,
      evidence,
      projectId,
      fingerprint: fingerprintFromEvidence(ins.kind, evidence),
    });
  }
  return drafts;
}

async function modelInsights(workspaceId: string, sourceIds: string[], now: Date): Promise<InsightDraft[]> {
  const monthAgo = new Date(now.getTime() - 30 * DAY);
  const weekAgo = new Date(now.getTime() - 7 * DAY);
  const [memories, docs] = await Promise.all([
    prisma.orgMemory.findMany({
      where: {
        AND: [
          everyoneMemoryWhere(workspaceId, sourceIds),
          { status: "active", type: { in: ["risk", "question", "commitment", "decision", "milestone"] } },
          { OR: [{ createdAt: { gte: monthAgo } }, { updatedAt: { gte: monthAgo } }] },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: 60,
      select: { id: true, type: true, title: true, content: true, occurredAt: true, createdAt: true, projectId: true, sourceName: true, sourceDocument: { select: { id: true, title: true, url: true } } },
    }),
    prisma.document.findMany({
      where: { AND: [everyoneDocumentWhere(workspaceId, sourceIds), { indexedAt: { gte: weekAgo } }, { rawContent: { not: null } }] },
      orderBy: { indexedAt: "desc" },
      take: 25,
      select: { id: true, title: true, url: true, rawContent: true, indexedAt: true, source: { select: { type: true } }, projects: { where: { status: "confirmed" }, select: { projectId: true } } },
    }),
  ]);
  if (memories.length + docs.length < 2) return [];

  const items: Item[] = [
    ...memories.map((m, i) => ({
      ref: `M${i + 1}`,
      text: `${m.title}. ${m.content}`,
      evidence: m.sourceDocument
        ? { documentId: m.sourceDocument.id, memoryId: null, title: m.sourceDocument.title, url: m.sourceDocument.url }
        : { memoryId: m.id, documentId: null, title: m.title },
      projectIds: m.projectId ? [m.projectId] : [],
      block: untrustedBlock("memory", { ref: `M${i + 1}`, type: m.type, date: (m.occurredAt ?? m.createdAt).toISOString().slice(0, 10), from: m.sourceName }, `${m.title}: ${m.content}`),
    })),
    ...docs.map((d, i) => ({
      ref: `D${i + 1}`,
      text: `${d.title}. ${(d.rawContent ?? "").slice(0, 1500)}`,
      evidence: { documentId: d.id, title: d.title, url: d.url },
      projectIds: d.projects.map((p) => p.projectId),
      block: untrustedBlock("document", { ref: `D${i + 1}`, title: d.title, tool: d.source.type, updated: d.indexedAt?.toISOString().slice(0, 10) }, (d.rawContent ?? "").slice(0, 1500)),
    })),
  ];
  const raw = await structuredCall({
    workspaceId,
    feature: "insights",
    model: MAIN_MODEL,
    system: SYSTEM,
    user: `Today is ${now.toISOString().slice(0, 10)}.\n\n${items.map((i) => i.block).join("\n")}`,
    schema: ModelSchema,
    maxTokens: 6000,
    effort: "medium",
  });
  return draftsFromModel(raw, items);
}

export interface GenerateResult {
  stale: number;
  fromModel: number;
  created: number;
  updated: number;
  modelSkipped: string | null;
}

export async function generateContentInsights(workspaceId: string, now = new Date()): Promise<GenerateResult> {
  const sourceIds = await everyoneSourceIds(workspaceId);
  const stale = await findStaleKnowledge(workspaceId, sourceIds, now);
  let fromModel: InsightDraft[] = [];
  let modelSkipped: string | null = null;
  const allowance = await aiAllowance(workspaceId, "insights");
  if (allowance.allowed) {
    try {
      fromModel = await modelInsights(workspaceId, sourceIds, now);
    } catch (err) {
      modelSkipped = err instanceof Error ? err.message.slice(0, 200) : "model call failed";
    }
  } else {
    modelSkipped = allowance.reason;
  }
  const res = await upsertInsights(workspaceId, [...stale, ...fromModel], now);
  return { stale: stale.length, fromModel: fromModel.length, created: res.created.length, updated: res.updated, modelSkipped };
}
