import { prisma } from "@/lib/db";
import { authenticateApiKey, v1Error, v1HandleError, v1Json } from "@/lib/api-auth";
import { apiScopedSourceIds } from "../_lib/retrieve";
import { DOCUMENT_SELECT, presentDocument } from "../_lib/documents";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/v1/documents (scope: documents:read). Pages through document metadata in sources shared
 * with everyone, excluding restricted documents. Query: limit (1-100, default 50), cursor (the
 * `nextCursor` of the previous page), sourceId, q (title contains).
 */
export async function GET(request: Request) {
  try {
    const { workspace } = await authenticateApiKey(request, "documents:read");
    const params = new URL(request.url).searchParams;
    const limit = Math.min(100, Math.max(1, Number.parseInt(params.get("limit") ?? "50", 10) || 50));
    const cursor = params.get("cursor");
    const sourceId = params.get("sourceId");
    const q = params.get("q")?.trim().slice(0, 200);
    if (cursor && !UUID_RE.test(cursor)) return v1Error(400, "invalid_request", "cursor is not valid.");
    if (sourceId && !UUID_RE.test(sourceId)) return v1Error(400, "invalid_request", "sourceId is not valid.");

    const sourceIds = await apiScopedSourceIds(workspace.id, sourceId ? [sourceId] : undefined);
    const rows = await prisma.document.findMany({
      where: {
        workspaceId: workspace.id,
        sourceId: { in: sourceIds },
        aclMode: { not: "restricted" },
        ...(q ? { title: { contains: q, mode: "insensitive" as const } } : {}),
      },
      orderBy: { id: "asc" },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: DOCUMENT_SELECT,
    });
    const page = rows.slice(0, limit);
    return v1Json({
      documents: page.map(presentDocument),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    });
  } catch (err) {
    return v1HandleError(err, "documents");
  }
}
