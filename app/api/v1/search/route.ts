import { z } from "zod";
import { authenticateApiKey, v1Error, v1HandleError, v1Json } from "@/lib/api-auth";
import { apiRetrieve, safeHttpUrl, snippetOf } from "../_lib/retrieve";

export const dynamic = "force-dynamic";

const schema = z.object({
  query: z.string().trim().min(1).max(500),
  limit: z.number().int().min(1).max(20).optional().default(8),
  sourceIds: z.array(z.string().uuid()).max(100).optional(),
});

/**
 * POST /api/v1/search (scope: search). Hybrid search over sources shared with everyone in the
 * workspace. Returns passages with their document, best first.
 */
export async function POST(request: Request) {
  try {
    const { workspace } = await authenticateApiKey(request, "search");
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return v1Error(400, "invalid_request", parsed.error.issues[0]?.message ?? "Invalid request body.");
    const { query, limit, sourceIds } = parsed.data;

    const chunks = await apiRetrieve({ workspaceId: workspace.id, query, sourceIds, limit, maxPerDocument: 2 });
    return v1Json({
      results: chunks.map((c) => ({
        chunkId: c.id,
        documentId: c.documentId,
        sourceId: c.sourceId,
        title: (c.metadata.document_title as string | undefined) ?? c.documentTitle ?? "Untitled",
        url: safeHttpUrl(c.metadata.url) ?? safeHttpUrl(c.documentUrl),
        sourceType: c.sourceKind,
        snippet: snippetOf(c.content, 400),
        score: Math.round(c.score * 1000) / 1000,
        matchedBy: c.matchedBy,
        updatedAt: (c.documentSourceUpdatedAt ?? c.documentUpdatedAt ?? c.createdAt)?.toISOString() ?? null,
      })),
    });
  } catch (err) {
    return v1HandleError(err, "search");
  }
}
