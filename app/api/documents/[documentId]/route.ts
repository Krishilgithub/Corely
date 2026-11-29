/**
 * GET    /api/documents/:documentId   Metadata of one document the caller may read.
 *        Add ?content=true for its text (still only when the caller may read the source).
 * DELETE /api/documents/:documentId   Remove a document and its search index (sources:write,
 *        and the caller must manage its source).
 */

import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getSourceForUser } from "@/lib/source-access";
import { deleteDocumentById } from "@/modules/sources/pipeline";
import { documentRouteError, DOCUMENT_LIST_SELECT, refreshSourceCount } from "../shared";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ documentId: string }> };

const isUuid = (v: string) => z.string().uuid().safeParse(v).success;

async function loadDocument(workspaceId: string, documentId: string) {
  if (!isUuid(documentId)) return null;
  return prisma.document.findFirst({
    where: { id: documentId, workspaceId },
    select: { id: true, sourceId: true },
  });
}

export async function GET(request: NextRequest, { params }: Ctx) {
  try {
    const user = await requirePermission(Permissions.SOURCES_READ);
    const { documentId } = await params;

    const doc = await loadDocument(user.workspaceId, documentId);
    const access = doc ? await getSourceForUser(user, doc.sourceId) : null;
    // A document the caller can't read is reported exactly like a missing one.
    if (!doc || !access?.canRead) return errorResponse("Document not found", 404);

    const withContent = request.nextUrl.searchParams.get("content") === "true";
    const document = await prisma.document.findUnique({
      where: { id: doc.id },
      select: { ...DOCUMENT_LIST_SELECT, ...(withContent ? { rawContent: true } : {}) },
    });
    return successResponse({ document });
  } catch (error) {
    return documentRouteError(error, "GET /api/documents/[documentId]");
  }
}

export async function DELETE(_request: NextRequest, { params }: Ctx) {
  try {
    const user = await requirePermission(Permissions.SOURCES_WRITE);
    const { documentId } = await params;

    const doc = await loadDocument(user.workspaceId, documentId);
    const access = doc ? await getSourceForUser(user, doc.sourceId) : null;
    if (!doc || !access?.canRead) return errorResponse("Document not found", 404);
    if (!access.canManage) return errorResponse("Only the person who connected this source can delete its documents", 403);

    // Memories extracted from the document would otherwise lose their link and with it their
    // visibility rule (they would show as hand-written to everyone).
    await prisma.orgMemory.deleteMany({ where: { workspaceId: user.workspaceId, sourceDocumentId: doc.id } });
    await deleteDocumentById(doc.id);
    await refreshSourceCount(doc.sourceId);

    return successResponse({ deleted: true });
  } catch (error) {
    return documentRouteError(error, "DELETE /api/documents/[documentId]");
  }
}
