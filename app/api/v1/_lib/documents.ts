import { Prisma } from "@prisma/client";
import { safeHttpUrl } from "./retrieve";

/** Fields every document response carries (metadata only: never content). */
export const DOCUMENT_SELECT = {
  id: true,
  sourceId: true,
  title: true,
  fileType: true,
  url: true,
  indexStatus: true,
  indexedAt: true,
  sourceUpdatedAt: true,
  updatedAt: true,
  source: { select: { type: true, name: true } },
} satisfies Prisma.DocumentSelect;

export type DocumentRow = Prisma.DocumentGetPayload<{ select: typeof DOCUMENT_SELECT }>;

export function presentDocument(d: DocumentRow) {
  return {
    id: d.id,
    sourceId: d.sourceId,
    sourceType: d.source.type,
    sourceName: d.source.name,
    title: d.title,
    fileType: d.fileType,
    url: safeHttpUrl(d.url),
    indexStatus: d.indexStatus,
    indexedAt: d.indexedAt?.toISOString() ?? null,
    updatedAt: (d.sourceUpdatedAt ?? d.updatedAt).toISOString(),
  };
}

