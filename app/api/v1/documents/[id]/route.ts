import { prisma } from "@/lib/db";
import { authenticateApiKey, apiKeySourceIds, v1Error, v1HandleError, v1Json } from "@/lib/api-auth";
import { DOCUMENT_SELECT, presentDocument } from "../../_lib/documents";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/v1/documents/:id (scope: documents:read). Metadata of one document. A document the key
 * may not read (private source, restricted ACL, other workspace) answers 404 like a missing one.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { workspace } = await authenticateApiKey(request, "documents:read");
    const { id } = await params;
    if (!UUID_RE.test(id)) return v1Error(404, "not_found", "Document not found.");
    const sourceIds = await apiKeySourceIds(workspace.id);
    const doc = await prisma.document.findFirst({
      where: { id, workspaceId: workspace.id, sourceId: { in: sourceIds }, aclMode: { not: "restricted" } },
      select: DOCUMENT_SELECT,
    });
    if (!doc) return v1Error(404, "not_found", "Document not found.");
    return v1Json({ document: presentDocument(doc) });
  } catch (err) {
    return v1HandleError(err, "document");
  }
}
