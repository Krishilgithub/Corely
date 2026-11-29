/**
 * Citations saved with an answer name the document they came from. When someone else reads
 * the conversation (it was shared, or an admin opened an ownerless one), or the owner lost
 * access to a source since, citations from sources the reader can't read must not reveal
 * that document: only its type and score stay.
 */
export function redactCitations(sources: unknown, visibleSourceIds: Set<string>, readerIsOwner: boolean): unknown {
  if (!Array.isArray(sources)) return sources;
  return sources.map((src) => {
    if (!src || typeof src !== "object" || Array.isArray(src)) return src;
    const s = src as Record<string, unknown>;
    if (typeof s.sourceId === "string" && visibleSourceIds.has(s.sourceId)) return s;
    // Citations saved before answers recorded their source id can't be checked. The person
    // who asked saw them when the answer was written; anyone else gets them redacted.
    if (typeof s.sourceId !== "string" && readerIsOwner) return s;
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
