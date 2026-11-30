/**
 * GET    /api/documents/:documentId   Metadata of one document the caller may read (readable source
 *        and, when the document is restricted in its tool, a matching principal: CON-02).
 *        Add ?content=true for its text (same rule).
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
import { canReadDocument } from "@/lib/document-access";
import { logAudit } from "@/lib/audit";
import { deleteDocumentById } from "@/modules/sources/pipeline";
import { documentRouteError, DOCUMENT_LIST_SELECT, refreshSourceCount, withAccessSummary } from "../shared";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ documentId: string }> };

const isUuid = (v: string) => z.string().uuid().safeParse(v).success;

async function loadDocument(workspaceId: string, documentId: string) {
  if (!isUuid(documentId)) return null;
  return prisma.document.findFirst({
    where: { id: documentId, workspaceId },
    select: { id: true, sourceId: true, title: true },
  });
}

export async function GET(request: NextRequest, { params }: Ctx) {
  try {
    const user = await requirePermission(Permissions.SOURCES_READ);
    const { documentId } = await params;

    const doc = await loadDocument(user.workspaceId, documentId);
    // A document the caller can't read (source or document ACL) is reported exactly like a missing one.
    if (!doc || !(await canReadDocument(user, doc.id))) return errorResponse("Document not found", 404);

    const withContent = request.nextUrl.searchParams.get("content") === "true";
    const row = await prisma.document.findUnique({
      where: { id: doc.id },
      select: { ...DOCUMENT_LIST_SELECT, ...(withContent ? { rawContent: true } : {}) },
    });
    const [document] = row ? await withAccessSummary([row]) : [null];
    return successResponse({ document });
  } catch (error) {
    return documentRouteError(error, "GET /api/documents/[documentId]");
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  try {
    const user = await requirePermission(Permissions.SOURCES_WRITE);
    const { documentId } = await params;

    const doc = await loadDocument(user.workspaceId, documentId);
    const access = doc ? await getSourceForUser(user, doc.sourceId) : null;
    if (!doc || !access?.canRead || !(await canReadDocument(user, doc.id))) return errorResponse("Document not found", 404);
    if (!access.canManage) return errorResponse("Only the person who connected this source can delete its documents", 403);

    // Memories extracted from the document would otherwise lose their link and with it their
    // visibility rule (they would show as hand-written to everyone).
    await prisma.orgMemory.deleteMany({ where: { workspaceId: user.workspaceId, sourceDocumentId: doc.id } });
    await deleteDocumentById(doc.id);
    await refreshSourceCount(doc.sourceId);
    await logAudit({
      workspaceId: user.workspaceId,
      userId: user.id,
      action: "document.delete",
      targetType: "document",
      targetId: doc.id,
      details: `Deleted document "${doc.title.slice(0, 200)}" from ${access.source.name}`,
      metadata: { sourceId: doc.sourceId },
      request,
    });

    return successResponse({ deleted: true });
  } catch (error) {
    return documentRouteError(error, "DELETE /api/documents/[documentId]");
  }
}
