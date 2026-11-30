/**
 * Memory snapshots: a frozen copy of the workspace's memory at one moment (MemorySnapshot.content),
 * and a diff between two snapshots or a snapshot and now.
 *
 * Snapshots are shared with everyone who can read memory, so they only capture memory everyone may
 * see: not private memories, and not memories extracted from documents that are private, shared with
 * some roles only, or restricted in their tool (./access.ts everyoneMemoryWhere).
 */
import { prisma } from "@/lib/db";
import { everyoneMemoryWhere, everyoneSourceIds } from "./access";
import { memoryTopic } from "./types";

export const SNAPSHOT_MAX_ITEMS = 5000;

export interface SnapshotItem {
  id: string;
  type: string;
  title: string;
  content: string;
  status: string;
  topic: string | null;
  projectId: string | null;
  sourceDocumentId: string | null;
  occurredAt: string | null;
}

export interface SnapshotContent {
  version: 1;
  capturedAt: string;
  count: number;
  truncated: boolean;
  items: SnapshotItem[];
}

export async function captureMemory(workspaceId: string, now = new Date()): Promise<SnapshotContent> {
  const sources = await everyoneSourceIds(workspaceId);
  const rows = await prisma.orgMemory.findMany({
    where: { AND: [everyoneMemoryWhere(workspaceId, sources), { status: { not: "archived" } }] },
    orderBy: { createdAt: "asc" },
    take: SNAPSHOT_MAX_ITEMS + 1,
    select: { id: true, type: true, category: true, title: true, content: true, status: true, badges: true, topic: true, projectId: true, sourceDocumentId: true, occurredAt: true },
  });
  const items = rows.slice(0, SNAPSHOT_MAX_ITEMS).map((m) => ({
    id: m.id,
    type: m.type ?? m.category,
    title: m.title,
    content: m.content,
    status: m.status,
    topic: memoryTopic(m),
    projectId: m.projectId,
    sourceDocumentId: m.sourceDocumentId,
    occurredAt: m.occurredAt ? m.occurredAt.toISOString() : null,
  }));
  return { version: 1, capturedAt: now.toISOString(), count: items.length, truncated: rows.length > SNAPSHOT_MAX_ITEMS, items };
}

/** Reads stored snapshot content defensively (older snapshots were saved with `{}`). */
export function readSnapshotContent(value: unknown): SnapshotContent | null {
  const v = value as Partial<SnapshotContent> | null;
  if (!v || v.version !== 1 || !Array.isArray(v.items)) return null;
  return v as SnapshotContent;
}

export interface SnapshotDiff {
  added: SnapshotItem[];
  removed: SnapshotItem[];
  changed: Array<{ before: SnapshotItem; after: SnapshotItem; fields: Array<"title" | "content" | "status"> }>;
  unchanged: number;
}

/** What changed from `before` to `after`. Pure. */
export function diffSnapshots(before: SnapshotContent, after: SnapshotContent): SnapshotDiff {
  const prev = new Map(before.items.map((i) => [i.id, i]));
  const next = new Map(after.items.map((i) => [i.id, i]));
  const diff: SnapshotDiff = { added: [], removed: [], changed: [], unchanged: 0 };
  for (const [id, a] of next) {
    const b = prev.get(id);
    if (!b) {
      diff.added.push(a);
      continue;
    }
    const fields = (["title", "content", "status"] as const).filter((f) => a[f] !== b[f]);
    if (fields.length) diff.changed.push({ before: b, after: a, fields: [...fields] });
    else diff.unchanged++;
  }
  for (const [id, b] of prev) if (!next.has(id)) diff.removed.push(b);
  return diff;
}
