import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { errorResponse } from "@/lib/api-response";
import { summarizeDocumentAccess } from "@/lib/document-access";

/** Metadata a document list may show. Never rawContent: content is only read through Ask/search. */
export const DOCUMENT_LIST_SELECT = {
  id: true,
  title: true,
  fileType: true,
  url: true,
  indexedAt: true,
  updatedAt: true,
  sourceUpdatedAt: true,
  indexStatus: true,
  sourceId: true,
  aclMode: true,
  source: { select: { id: true, name: true, type: true } },
} satisfies Prisma.DocumentSelect;

type ListedDocument = Prisma.DocumentGetPayload<{ select: typeof DOCUMENT_LIST_SELECT }>;

/**
 * Adds `access` to each listed document (CON-02): who can open it, as mirrored from its tool.
 *   { mode: "source" | "public", principals: 0 }   everyone who can see the source
 *   { mode: "restricted", principals: N }          only N people/groups (and the source's owner)
 * The principals themselves (emails, ids) are never returned.
 */
export async function withAccessSummary<T extends Pick<ListedDocument, "id" | "aclMode">>(docs: T[]) {
  const summary = await summarizeDocumentAccess(docs);
  return docs.map(({ aclMode: _aclMode, ...d }) => {
    void _aclMode;
    return { ...d, access: summary.get(d.id) ?? { mode: "source" as const, principals: 0 } };
  });
}

/** Keeps Source.itemsIndexed equal to the real number of documents. */
export async function refreshSourceCount(sourceId: string) {
  const count = await prisma.document.count({ where: { sourceId } });
  await prisma.source.update({ where: { id: sourceId }, data: { itemsIndexed: count } }).catch(() => undefined);
}

/** Turns the errors auth()/requirePermission() throw into the usual API replies. */
export function documentRouteError(error: unknown, label: string) {
  if (error instanceof Error) {
    if (error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error.message === "Unauthorized" || error.message === "User not found") return errorResponse("Unauthorized", 401);
  }
  console.error(`${label} error:`, error);
  return errorResponse("Internal Server Error", 500);
}
