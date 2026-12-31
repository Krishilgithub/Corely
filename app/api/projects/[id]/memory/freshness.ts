import { freshnessReferenceDate } from "@/lib/freshness";

/**
 * The date a project memory's freshness is measured from, the same way answers measure theirs
 * (freshnessReferenceDate): the source document's last edit in its tool, falling back to when Noviant
 * indexed it. Memories without a document (added by hand) use when the event happened.
 */
export function memoryFreshnessDate(
  m: { occurredAt: Date | null; createdAt: Date },
  doc: { sourceUpdatedAt: Date | null; updatedAt: Date } | null
): Date {
  if (!doc) return m.occurredAt ?? m.createdAt;
  return freshnessReferenceDate({ documentSourceUpdatedAt: doc.sourceUpdatedAt, documentUpdatedAt: doc.updatedAt, createdAt: m.createdAt });
}
