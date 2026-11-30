import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./db";
import { metadataScopeCondition, type ScopeType } from "./document-scope";
import { generateEmbedding, isEmbeddingConfigured, toVectorLiteral } from "./embeddings";
import { aiAllowance } from "./memory/budget";
import { CLASSIFIER_MODEL, structuredCall, untrustedBlock } from "./memory/llm";

/**
 * Works out which documents belong to a project, and keeps document_projects up to date (AI-15).
 * Ways to match, most reliable first:
 *
 *  1. linked – the document sits inside a scope linked to the project (Slack channel, Drive folder,
 *              repo, Notion page tree…). Confirmed.
 *  2. rule   – the project's name, other names or key appear in the title (confirmed), a ticket
 *              reference like "ATL-123" appears in the text (confirmed), or a name appears in the
 *              body (suggested).
 *  3. ai     – embedding similarity between the project (name, other names, description, summary)
 *              and the document's chunks. Clear matches become suggestions; borderline ones are
 *              shown to a small model first and only suggested if it agrees. AI never confirms on
 *              its own: a person confirms or rejects the suggestion.
 *
 * Incremental: after a sync only the documents that changed are matched (matchChangedDocuments, run
 * by the source.synced handler in lib/jobs/register/memory-insights.ts). The full per-project
 * recompute (refreshProjectTags) runs only when a project is created or its names, key or links change.
 *
 * People's decisions always win: rows marked "manual" or "rejected" are never changed here.
 */

type Method = "linked" | "rule" | "ai";
type Match = { method: Method; confidence: number; status: "confirmed" | "suggested" };

const RANK: Record<string, number> = { linked: 3, rule_title: 2, rule_key: 1.5, rule_text: 1, ai: 0.5 };

function envNumber(name: string, fallback: number) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 && n < 1 ? n : fallback;
}
/** Similarity at or above which a document is suggested without asking the model. */
export const AI_SUGGEST_SIMILARITY = envNumber("PROJECT_AI_SUGGEST_SIMILARITY", 0.5);
/** Below this, a document is not considered at all. In between, the model decides. */
export const AI_MIN_SIMILARITY = envNumber("PROJECT_AI_MIN_SIMILARITY", 0.38);

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Names worth matching on: long enough that they are unlikely to be ordinary words. */
export function matchTerms(name: string, aliases: unknown): string[] {
  const list = [name, ...(Array.isArray(aliases) ? aliases.map(String) : [])]
    .map(t => t.trim())
    .filter(t => t.length >= 4);
  return Array.from(new Set(list.map(t => t.toLowerCase())));
}

type ProjectTerms = { name: string; key: string | null; aliases: unknown };

/** Pure: how a document matches a project by its words, or null. Mirrors the SQL rules below. */
export function ruleMatch(project: ProjectTerms, doc: { title: string; rawContent: string | null }): { rank: number; match: Match } | null {
  const terms = matchTerms(project.name, project.aliases);
  const key = project.key?.trim().toUpperCase() || null;
  const word = (list: string[]) => new RegExp(`(^|[^\\p{L}\\p{N}_])(${list.map(escapeRegex).join("|")})(?=$|[^\\p{L}\\p{N}_])`, "iu");
  const titleTerms = [...terms, ...(key ? [key.toLowerCase()] : [])];
  if (titleTerms.length && word(titleTerms).test(doc.title)) {
    return { rank: RANK.rule_title, match: { method: "rule", confidence: 0.9, status: "confirmed" } };
  }
  const body = doc.rawContent ?? "";
  if (key && new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRegex(key)}-[0-9]+(?=$|[^\\p{L}\\p{N}_])`, "iu").test(body)) {
    return { rank: RANK.rule_key, match: { method: "rule", confidence: 0.85, status: "confirmed" } };
  }
  const bodyTerms = terms.filter(t => t.length >= 5);
  if (bodyTerms.length && word(bodyTerms).test(body)) {
    return { rank: RANK.rule_text, match: { method: "rule", confidence: 0.6, status: "suggested" } };
  }
  return null;
}

/** Pure: what an embedding similarity means. "ask" = borderline, let the model decide. */
export function classifySimilarity(similarity: number | null | undefined): "suggest" | "ask" | "none" {
  if (similarity == null || !Number.isFinite(similarity)) return "none";
  if (similarity >= AI_SUGGEST_SIMILARITY) return "suggest";
  if (similarity >= AI_MIN_SIMILARITY) return "ask";
  return "none";
}

// ── Linked scopes ────────────────────────────────────────────────────────────

type LinkRow = { sourceId: string; scopeType: string; scopeId: string };

/** Documents inside one linked scope, optionally only among `onlyIds`. */
async function documentsInScope(workspaceId: string, link: LinkRow, onlyIds?: string[]): Promise<string[]> {
  const type = link.scopeType as ScopeType | "source";
  const idFilter = onlyIds ? Prisma.sql`AND id = ANY(${onlyIds}::uuid[])` : Prisma.empty;

  if (type === "source") {
    const docs = await prisma.document.findMany({
      where: { workspaceId, sourceId: link.sourceId, ...(onlyIds ? { id: { in: onlyIds } } : {}) },
      select: { id: true },
    });
    return docs.map(d => d.id);
  }

  if (type === "page") {
    // Notion: the page itself plus every page below it. Each document knows only its parent, so walk
    // upwards through the source's documents.
    const docs = await prisma.$queryRaw<Array<{ id: string; external_id: string; parent_id: string | null }>>`
      SELECT id, external_id, metadata->>'parentId' AS parent_id
      FROM documents WHERE workspace_id = ${workspaceId}::uuid AND source_id = ${link.sourceId}::uuid`;
    const parentOf = new Map(docs.map(d => [d.external_id, d.parent_id]));
    const target = link.scopeId.replace(/-/g, "");
    const norm = (v: string | null | undefined) => (v ? v.replace(/-/g, "") : v);
    const wanted = onlyIds ? new Set(onlyIds) : null;
    return docs
      .filter(d => !wanted || wanted.has(d.id))
      .filter(d => {
        let cur: string | null | undefined = d.external_id;
        for (let i = 0; i < 25 && cur; i++) {
          if (norm(cur) === target) return true;
          cur = parentOf.get(cur) ?? null;
        }
        return false;
      })
      .map(d => d.id);
  }

  // Asana projects, Jira projects and Confluence spaces live in the documents' own metadata keys.
  const containment = JSON.stringify([{ type, id: link.scopeId }]);
  const inScope = metadataScopeCondition(type, link.scopeId) ?? Prisma.sql`metadata->'scopes' @> ${containment}::jsonb`;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM documents
    WHERE workspace_id = ${workspaceId}::uuid
      AND source_id = ${link.sourceId}::uuid
      AND ${inScope} ${idFilter}`;
  return rows.map(r => r.id);
}

// ── Rules over the whole workspace (one project, on create/edit) ────────────

async function documentsByRules(workspaceId: string, project: ProjectTerms): Promise<Map<string, { rank: number; match: Match }>> {
  const out = new Map<string, { rank: number; match: Match }>();
  const put = (id: string, rank: number, match: Match) => {
    const prev = out.get(id);
    if (!prev || prev.rank < rank) out.set(id, { rank, match });
  };
  const terms = matchTerms(project.name, project.aliases);
  const key = project.key?.trim().toUpperCase() || null;

  const titleTerms = [...terms, ...(key ? [key.toLowerCase()] : [])];
  if (titleTerms.length) {
    const titleRe = `\\m(${titleTerms.map(escapeRegex).join("|")})\\M`;
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM documents WHERE workspace_id = ${workspaceId}::uuid AND title ~* ${titleRe}`;
    rows.forEach(r => put(r.id, RANK.rule_title, { method: "rule", confidence: 0.9, status: "confirmed" }));
  }
  if (key) {
    const keyRe = `\\m${escapeRegex(key)}-[0-9]+\\M`;
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM documents WHERE workspace_id = ${workspaceId}::uuid AND raw_content ~* ${keyRe}`;
    rows.forEach(r => put(r.id, RANK.rule_key, { method: "rule", confidence: 0.85, status: "confirmed" }));
  }
  const bodyTerms = terms.filter(t => t.length >= 5);
  if (bodyTerms.length) {
    const bodyRe = `\\m(${bodyTerms.map(escapeRegex).join("|")})\\M`;
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM documents WHERE workspace_id = ${workspaceId}::uuid AND raw_content ~* ${bodyRe}`;
    rows.forEach(r => put(r.id, RANK.rule_text, { method: "rule", confidence: 0.6, status: "suggested" }));
  }
  return out;
}

// ── Semantic matching ────────────────────────────────────────────────────────

type ProjectForAi = { id: string; workspaceId: string; name: string; key: string | null; aliases: unknown; description: string | null; summary: string | null };

function projectText(p: ProjectForAi): string {
  const aliases = Array.isArray(p.aliases) ? p.aliases.map(String).join(", ") : "";
  return [p.name, p.key, aliases, p.description, p.summary?.slice(0, 1500)].filter(Boolean).join(". ");
}

async function projectVector(p: ProjectForAi): Promise<number[] | null> {
  if (!isEmbeddingConfigured()) return null;
  try {
    return await generateEmbedding(projectText(p), { workspaceId: p.workspaceId, feature: "memory", retry: { retries: 2 } });
  } catch (err) {
    console.error("[Projects] Could not embed project:", err instanceof Error ? err.message : "error");
    return null;
  }
}

/** Best chunk similarity per document, for these documents. */
async function similarityFor(vector: number[], documentIds: string[]): Promise<Map<string, number>> {
  if (documentIds.length === 0) return new Map();
  const vec = toVectorLiteral(vector);
  const rows = await prisma.$queryRaw<Array<{ document_id: string; sim: number }>>`
    SELECT document_id, MAX(1 - (embedding <=> ${vec}::vector)) AS sim
    FROM document_chunks WHERE document_id = ANY(${documentIds}::uuid[]) AND embedding IS NOT NULL
    GROUP BY document_id`;
  return new Map(rows.map(r => [r.document_id, Number(r.sim)]));
}

/** Nearest documents in the whole workspace (HNSW over chunks), best similarity per document. */
async function nearestDocuments(workspaceId: string, vector: number[], take = 40): Promise<Map<string, number>> {
  const vec = toVectorLiteral(vector);
  const [, rows] = await prisma.$transaction([
    prisma.$executeRawUnsafe("SET LOCAL hnsw.ef_search = 400"),
    prisma.$queryRaw<Array<{ document_id: string; sim: number }>>`
      SELECT document_id, 1 - (embedding <=> ${vec}::vector) AS sim
      FROM document_chunks WHERE workspace_id = ${workspaceId}::uuid AND embedding IS NOT NULL
      ORDER BY embedding <=> ${vec}::vector LIMIT 300`,
  ]);
  const best = new Map<string, number>();
  for (const r of rows) best.set(r.document_id, Math.max(best.get(r.document_id) ?? 0, Number(r.sim)));
  return new Map([...best.entries()].sort((a, b) => b[1] - a[1]).slice(0, take));
}

const ConfirmSchema = z.object({ belongs: z.boolean(), confidence: z.number() });

/** Asks the small model whether a borderline document is about the project. */
async function confirmWithModel(p: ProjectForAi, documentId: string): Promise<{ belongs: boolean; confidence: number } | null> {
  const doc = await prisma.document.findUnique({ where: { id: documentId }, select: { title: true, rawContent: true } });
  if (!doc?.rawContent) return null;
  const res = await structuredCall({
    workspaceId: p.workspaceId,
    feature: "memory",
    model: CLASSIFIER_MODEL,
    system: `You decide whether a document is about a specific project of a company. Answer belongs=true only if the document is mainly or substantially about this project (not just a passing mention), with confidence 0-1.
Project: ${JSON.stringify(projectText(p).slice(0, 2000))}`,
    user: untrustedBlock("document", { title: doc.title }, doc.rawContent.slice(0, 4000)),
    schema: ConfirmSchema,
    maxTokens: 500,
  });
  return res ? { belongs: res.belongs, confidence: Math.max(0, Math.min(1, res.confidence)) } : null;
}

/**
 * AI matches for one project among candidate documents and their similarities. Borderline documents
 * cost one small-model call each, within the workspace's memory budget.
 */
async function aiMatches(p: ProjectForAi, sims: Map<string, number>, maxAsks = 10): Promise<Map<string, Match>> {
  const out = new Map<string, Match>();
  let asks = 0;
  for (const [documentId, sim] of [...sims.entries()].sort((a, b) => b[1] - a[1])) {
    const verdict = classifySimilarity(sim);
    if (verdict === "suggest") {
      out.set(documentId, { method: "ai", confidence: Math.round(sim * 100) / 100, status: "suggested" });
    } else if (verdict === "ask" && asks < maxAsks) {
      const allowance = await aiAllowance(p.workspaceId, "memory");
      if (!allowance.allowed) break;
      asks++;
      try {
        const res = await confirmWithModel(p, documentId);
        if (res?.belongs) out.set(documentId, { method: "ai", confidence: Math.round(Math.min(sim, res.confidence) * 100) / 100, status: "suggested" });
      } catch (err) {
        console.error("[Projects] Match confirmation failed:", err instanceof Error ? err.message : "error");
      }
    }
  }
  return out;
}

// ── Writing ──────────────────────────────────────────────────────────────────

/** Upserts matches without overriding people's decisions; a better method replaces a weaker one. */
async function writeMatches(projectId: string, desired: Map<string, { rank: number; match: Match }>) {
  if (desired.size === 0) return { linked: 0, rule: 0, suggested: 0, ai: 0 };
  const existing = await prisma.documentProject.findMany({ where: { projectId, documentId: { in: [...desired.keys()] } } });
  const byDoc = new Map(existing.map(e => [e.documentId, e]));
  const stats = { linked: 0, rule: 0, suggested: 0, ai: 0 };
  const ops = [];
  for (const [documentId, { match }] of desired) {
    const prev = byDoc.get(documentId);
    if (prev && (prev.method === "manual" || prev.status === "rejected")) continue;
    const prevRank = prev ? (prev.method === "linked" ? RANK.linked : prev.method === "ai" ? RANK.ai : prev.status === "confirmed" ? RANK.rule_title : RANK.rule_text) : -1;
    if (prev && match.method === "ai" && prevRank > RANK.ai) continue; // never downgrade a rule/link to an AI guess
    if (prev && prev.method === match.method && prev.status === match.status && prev.confidence === match.confidence) continue;
    if (match.method === "linked") stats.linked++;
    else if (match.method === "ai") stats.ai++;
    else if (match.status === "suggested") stats.suggested++;
    else stats.rule++;
    ops.push(
      prisma.documentProject.upsert({
        where: { documentId_projectId: { documentId, projectId } },
        create: { documentId, projectId, ...match },
        update: match,
      })
    );
  }
  for (let i = 0; i < ops.length; i += 200) await prisma.$transaction(ops.slice(i, i + 200));
  return stats;
}

export type RefreshResult = { linked: number; rule: number; suggested: number; ai: number; removed: number };

/**
 * Recomputes the automatic tags of one project over the whole workspace. Run when a project is
 * created or its names, key or links change; safe to run any time.
 */
export async function refreshProjectTags(projectId: string): Promise<RefreshResult> {
  const project = await prisma.project.findUnique({ where: { id: projectId }, include: { links: true } });
  if (!project) return { linked: 0, rule: 0, suggested: 0, ai: 0, removed: 0 };

  const desired = await documentsByRules(project.workspaceId, project);
  for (const link of project.links) {
    for (const id of await documentsInScope(project.workspaceId, link)) {
      desired.set(id, { rank: RANK.linked, match: { method: "linked", confidence: 1, status: "confirmed" } });
    }
  }

  // Rule/linked rows that no longer match are removed (AI suggestions stay until a person decides).
  const existing = await prisma.documentProject.findMany({ where: { projectId } });
  const stale = existing.filter(e => (e.method === "linked" || e.method === "rule") && e.status !== "rejected" && !desired.has(e.documentId));
  for (let i = 0; i < stale.length; i += 200) {
    await prisma.documentProject.deleteMany({ where: { projectId, documentId: { in: stale.slice(i, i + 200).map(e => e.documentId) } } });
  }

  if (project.status !== "archived") {
    const vector = await projectVector(project);
    if (vector) {
      const near = await nearestDocuments(project.workspaceId, vector);
      for (const id of desired.keys()) near.delete(id);
      for (const [id, match] of await aiMatches(project, near)) desired.set(id, { rank: RANK.ai, match });
    }
  }

  const stats = await writeMatches(projectId, desired);
  return { ...stats, removed: stale.length };
}

export type IncrementalResult = { documents: number; projects: number; matched: number; affectedProjects: string[] };

/**
 * Matches only these (changed) documents against every active project: linked scopes, rules in
 * memory, then embedding similarity. Returns the projects whose documents changed.
 */
export async function matchChangedDocuments(workspaceId: string, documentIds: string[]): Promise<IncrementalResult> {
  const ids = [...new Set(documentIds)];
  const result: IncrementalResult = { documents: ids.length, projects: 0, matched: 0, affectedProjects: [] };
  if (ids.length === 0) return result;
  const projects = await prisma.project.findMany({
    where: { workspaceId, NOT: { status: { in: ["archived", "completed"] } } },
    include: { links: true },
  });
  result.projects = projects.length;
  if (projects.length === 0) return result;

  const docs = await prisma.document.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true, title: true, rawContent: true } });
  const docIds = docs.map(d => d.id);
  const affected = new Set<string>();

  for (const project of projects) {
    try {
      const desired = new Map<string, { rank: number; match: Match }>();
      for (const d of docs) {
        const m = ruleMatch(project, d);
        if (m) desired.set(d.id, m);
      }
      for (const link of project.links) {
        for (const id of await documentsInScope(workspaceId, link, docIds)) {
          desired.set(id, { rank: RANK.linked, match: { method: "linked", confidence: 1, status: "confirmed" } });
        }
      }
      const rest = docIds.filter(id => !desired.has(id));
      if (rest.length) {
        const vector = await projectVector(project);
        if (vector) {
          for (const [id, match] of await aiMatches(project, await similarityFor(vector, rest), 5)) desired.set(id, { rank: RANK.ai, match });
        }
      }
      const stats = await writeMatches(project.id, desired);
      const written = stats.linked + stats.rule + stats.suggested + stats.ai;
      result.matched += written;
      // Summaries follow confirmed documents; any changed confirmed document counts.
      const confirmed = await prisma.documentProject.count({ where: { projectId: project.id, documentId: { in: docIds }, status: "confirmed" } });
      if (written > 0 || confirmed > 0) affected.add(project.id);
    } catch (err) {
      console.error(`[Projects] Incremental match failed for project ${project.id}:`, err instanceof Error ? err.message : "error");
    }
  }
  result.affectedProjects = [...affected];
  return result;
}

/** How far back the legacy whole-workspace refresh looks for changed documents. */
const LEGACY_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * Called by the `projects.refresh` job after a sync. Incremental: matches only documents indexed in
 * the last two hours (the sync burst that queued it), never the whole workspace.
 */
export async function refreshWorkspaceProjects(workspaceId: string, options: { documentIds?: string[]; since?: Date } = {}) {
  let ids = options.documentIds;
  if (!ids) {
    const since = options.since ?? new Date(Date.now() - LEGACY_WINDOW_MS);
    const rows = await prisma.document.findMany({ where: { workspaceId, indexedAt: { gte: since } }, select: { id: true }, take: 2000 });
    ids = rows.map(r => r.id);
  }
  return matchChangedDocuments(workspaceId, ids);
}
