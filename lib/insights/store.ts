/**
 * Persisted content insights (AI-05): the `insights` table.
 *
 *  - Upsert by (workspaceId, fingerprint): re-runs update an insight instead of duplicating it. The
 *    fingerprint is the kind plus the sorted evidence keys, so the same blocker found again from the
 *    same documents is the same insight even if the model words it differently.
 *  - Every upsert pushes expiresAt EXPIRE_DAYS ahead; an insight no run finds again fades out.
 *  - Dismiss is per person (dismissedBy); resolve is for the whole workspace (status). A resolved
 *    insight reopens when a later run finds it with new evidence.
 *  - Listing re-checks evidence against the viewer's access: an insight whose evidence they can no
 *    longer open is not shown to them, and evidence they can't open is dropped.
 */
import { createHash } from "crypto";
import type { Insight, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { emitEvent } from "@/lib/events";
import { documentAclWhere, type DocumentAccessContext } from "@/lib/document-access";
import { memoryReadWhere } from "@/lib/memory/access";

export const INSIGHT_KINDS = ["blocker", "risk", "stale", "decision", "trend", "contradiction"] as const;
export type InsightKind = (typeof INSIGHT_KINDS)[number];
export const INSIGHT_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type InsightSeverity = (typeof INSIGHT_SEVERITIES)[number];
export const EXPIRE_DAYS = 14;

export interface Evidence {
  documentId?: string | null;
  memoryId?: string | null;
  title: string;
  url?: string | null;
  quote?: string | null;
}

export interface InsightDraft {
  kind: InsightKind;
  title: string;
  body: string;
  severity: InsightSeverity;
  evidence: Evidence[];
  projectId?: string | null;
  fingerprint: string;
}

function evidenceKey(e: Evidence): string | null {
  return e.documentId ? `d:${e.documentId}` : e.memoryId ? `m:${e.memoryId}` : null;
}

/** Stable key for an insight: its kind and what it is based on. */
export function fingerprintFor(kind: string, keys: string[]): string {
  const sorted = [...new Set(keys.filter(Boolean))].sort();
  return createHash("sha256").update(`${kind}|${sorted.join(",")}`).digest("hex").slice(0, 40);
}

export function fingerprintFromEvidence(kind: string, evidence: Evidence[]): string {
  return fingerprintFor(kind, evidence.map(evidenceKey).filter((k): k is string => !!k));
}

export function readEvidence(value: unknown): Evidence[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((e): e is Record<string, unknown> => !!e && typeof e === "object")
    .map((e) => ({
      documentId: typeof e.documentId === "string" ? e.documentId : null,
      memoryId: typeof e.memoryId === "string" ? e.memoryId : null,
      title: typeof e.title === "string" ? e.title : "Source",
      url: typeof e.url === "string" ? e.url : null,
      quote: typeof e.quote === "string" ? e.quote : null,
    }));
}

function dismissedList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export interface UpsertResult {
  created: Insight[];
  updated: number;
  reopened: number;
}

export async function upsertInsights(workspaceId: string, drafts: InsightDraft[], now = new Date()): Promise<UpsertResult> {
  const result: UpsertResult = { created: [], updated: 0, reopened: 0 };
  const expiresAt = new Date(now.getTime() + EXPIRE_DAYS * 86_400_000);
  const seen = new Set<string>();
  for (const d of drafts) {
    if (seen.has(d.fingerprint) || d.evidence.length === 0) continue;
    seen.add(d.fingerprint);
    const data = {
      kind: d.kind,
      title: d.title.slice(0, 200),
      body: d.body.slice(0, 2000),
      severity: d.severity,
      evidence: d.evidence as unknown as Prisma.InputJsonValue,
      projectId: d.projectId ?? null,
      expiresAt,
    };
    const prev = await prisma.insight.findUnique({ where: { workspaceId_fingerprint: { workspaceId, fingerprint: d.fingerprint } } });
    if (!prev) {
      try {
        result.created.push(await prisma.insight.create({ data: { workspaceId, fingerprint: d.fingerprint, status: "open", ...data } }));
      } catch {
        // Lost a race with a concurrent run: the other one created it.
        result.updated++;
      }
      continue;
    }
    // Resolved earlier and now backed by evidence it did not have then: it is back.
    const before = new Set(readEvidence(prev.evidence).map(evidenceKey));
    const newEvidence = d.evidence.some((e) => !before.has(evidenceKey(e)));
    const reopen = prev.status === "resolved" && newEvidence;
    await prisma.insight.update({ where: { id: prev.id }, data: { ...data, ...(reopen ? { status: "open" } : {}) } });
    if (reopen) result.reopened++;
    result.updated++;
  }
  for (const i of result.created) {
    if (i.severity === "high" || i.severity === "critical") {
      await emitEvent("insight.created", { insightId: i.id, kind: i.kind, severity: i.severity }, { workspaceId });
    }
  }
  return result;
}

/** Hide (or show again) an insight for one person. Returns false when it is not in the workspace. */
export async function setDismissed(workspaceId: string, insightId: string, userId: string, dismissed: boolean): Promise<boolean> {
  const needle = JSON.stringify([userId]);
  const n = dismissed
    ? await prisma.$executeRaw`
        UPDATE insights SET dismissed_by = CASE WHEN dismissed_by @> ${needle}::jsonb THEN dismissed_by ELSE dismissed_by || ${needle}::jsonb END
        WHERE id = ${insightId}::uuid AND workspace_id = ${workspaceId}::uuid`
    : await prisma.$executeRaw`
        UPDATE insights SET dismissed_by = COALESCE((SELECT jsonb_agg(v) FROM jsonb_array_elements(dismissed_by) v WHERE v <> to_jsonb(${userId}::text)), '[]'::jsonb)
        WHERE id = ${insightId}::uuid AND workspace_id = ${workspaceId}::uuid`;
  return n > 0;
}

/** Resolve or reopen for everyone. */
export async function setResolved(workspaceId: string, insightId: string, resolved: boolean): Promise<boolean> {
  const r = await prisma.insight.updateMany({ where: { id: insightId, workspaceId }, data: { status: resolved ? "resolved" : "open" } });
  return r.count > 0;
}

export interface InsightView {
  id: string;
  kind: string;
  title: string;
  body: string;
  severity: string;
  status: string;
  dismissed: boolean;
  projectId: string | null;
  evidence: Evidence[];
  createdAt: string;
  updatedAt: string;
}

export interface ListOptions {
  status?: "open" | "resolved" | "all";
  includeDismissed?: boolean;
  kind?: string | null;
  limit?: number;
  now?: Date;
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/** Insights a viewer may see, with evidence narrowed to what they can open. */
export async function listInsightsFor(ctx: DocumentAccessContext, options: ListOptions = {}): Promise<InsightView[]> {
  const now = options.now ?? new Date();
  const status = options.status ?? "open";
  const rows = await prisma.insight.findMany({
    where: {
      workspaceId: ctx.workspaceId,
      ...(status === "all" ? { status: { not: "dismissed" } } : { status }),
      ...(options.kind ? { kind: options.kind } : {}),
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    orderBy: { updatedAt: "desc" },
    take: 300,
  });

  const evidenceOf = new Map(rows.map((r) => [r.id, readEvidence(r.evidence)]));
  const docIds = [...new Set([...evidenceOf.values()].flat().map((e) => e.documentId).filter((x): x is string => !!x))];
  const memIds = [...new Set([...evidenceOf.values()].flat().map((e) => e.memoryId).filter((x): x is string => !!x))];
  const [docs, mems] = await Promise.all([
    docIds.length ? prisma.document.findMany({ where: { AND: [documentAclWhere(ctx), { id: { in: docIds } }] }, select: { id: true } }) : [],
    memIds.length ? prisma.orgMemory.findMany({ where: { AND: [memoryReadWhere(ctx), { id: { in: memIds } }] }, select: { id: true } }) : [],
  ]);
  const okDoc = new Set(docs.map((d) => d.id));
  const okMem = new Set(mems.map((m) => m.id));

  const out: InsightView[] = [];
  for (const r of rows) {
    const dismissed = dismissedList(r.dismissedBy).includes(ctx.userId);
    if (dismissed && !options.includeDismissed) continue;
    const evidence = evidenceOf.get(r.id)!.filter((e) => (e.documentId ? okDoc.has(e.documentId) : e.memoryId ? okMem.has(e.memoryId) : false));
    if (evidence.length === 0) continue;
    out.push({
      id: r.id,
      kind: r.kind,
      title: r.title,
      body: r.body,
      severity: r.severity,
      status: r.status,
      dismissed,
      projectId: r.projectId,
      evidence,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    });
  }
  out.sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) || b.updatedAt.localeCompare(a.updatedAt));
  return out.slice(0, Math.min(200, options.limit ?? 100));
}
