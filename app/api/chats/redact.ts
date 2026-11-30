/**
 * Citations saved with an answer name the document they came from. When someone else reads
 * the conversation (it was shared, or an admin opened an ownerless one), or the owner lost
 * access since, a citation the reader can't open must not reveal that document: only its type
 * and score stay. Two checks:
 *   - the citation's source must be one the reader can read (source visibility), and
 *   - when the citation names a document, the reader must be able to open that document
 *     (per-document ACLs, lib/document-access.ts readableDocumentIds). A document deleted since
 *     can't be checked and is redacted too.
 */
import type { AccessUser } from "@/lib/source-access";
import { readableDocumentIds } from "@/lib/document-access";

/** Document ids cited in these messages' saved sources. */
export function citedDocumentIds(messages: Array<{ sources: unknown }>): string[] {
  const ids = new Set<string>();
  for (const m of messages) {
    if (!Array.isArray(m.sources)) continue;
    for (const src of m.sources) {
      const id = src && typeof src === "object" ? (src as Record<string, unknown>).documentId : null;
      if (typeof id === "string" && id) ids.add(id);
    }
  }
  return [...ids];
}

/** The cited documents this reader may open (one query for the whole conversation). */
export async function readableCitedDocuments(user: AccessUser, messages: Array<{ sources: unknown }>): Promise<Set<string>> {
  const ids = citedDocumentIds(messages);
  return ids.length ? readableDocumentIds(user, ids) : new Set();
}

export function redactCitations(
  sources: unknown,
  visibleSourceIds: Set<string>,
  readerIsOwner: boolean,
  /** Documents the reader may open. Omitted = document ACLs are not checked. */
  readableDocIds?: Set<string>
): unknown {
  if (!Array.isArray(sources)) return sources;
  return sources.map((src) => {
    if (!src || typeof src !== "object" || Array.isArray(src)) return src;
    const s = src as Record<string, unknown>;
    const documentOk = !readableDocIds || typeof s.documentId !== "string" || !s.documentId || readableDocIds.has(s.documentId);
    if (typeof s.sourceId === "string" && visibleSourceIds.has(s.sourceId) && documentOk) return s;
    // Citations saved before answers recorded their source id can't be checked. The person
    // who asked saw them when the answer was written; anyone else gets them redacted.
    if (typeof s.sourceId !== "string" && readerIsOwner && documentOk) return s;
    return {
      title: "Restricted source",
      type: typeof s.type === "string" ? s.type : "knowledge",
      sourceType: typeof s.sourceType === "string" ? s.sourceType : null,
      confidenceScore: typeof s.confidenceScore === "number" ? s.confidenceScore : null,
      confidenceLabel: typeof s.confidenceLabel === "string" ? s.confidenceLabel : null,
      url: null,
      documentId: null,
      sourceId: null,
      restricted: true,
    };
  });
}
