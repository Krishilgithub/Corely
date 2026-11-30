import { NextRequest } from "next/server";
import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { z } from "zod";
import { hybridSearch, resolveRetrievalScope } from "@/lib/retrieval";

export const dynamic = "force-dynamic";

const searchSchema = z.object({
  query: z.string().trim().min(1).max(500),
  limit: z.number().int().min(1).max(20).optional().default(5),
  /** Optional: only these sources (intersected with what the user may read). */
  sourceIds: z.array(z.string().uuid()).max(100).optional(),
  /** Optional: only documents confirmed for this project. */
  projectId: z.string().uuid().optional(),
});

/**
 * POST /api/search: hybrid knowledge search (vector + full text + exact
 * identifiers, RRF-fused, diversified). No LLM reranking here: it runs on every
 * keystroke pause in the command palette, so it stays fast and free.
 */
export async function POST(request: NextRequest) {
  try {
    const { user, workspace } = await auth();

    const rl = await rateLimit(`search:${user.id}`, 60, 60);
    if (!rl.success) return errorResponse("Too many searches. Wait a moment and try again.", 429);

    const body = await request.json().catch(() => null);
    const result = searchSchema.safeParse(body);
    if (!result.success) return errorResponse("Invalid payload", 400);

    const { query, limit, sourceIds, projectId } = result.data;
    const workspaceId = workspace.id;

    if (projectId) {
      const project = await prisma.project.findFirst({ where: { id: projectId, workspaceId }, select: { id: true } });
      if (!project) return errorResponse("Project not found", 404);
    }

    // Permission-aware: only sources this user may read, and only documents they may open
    // in the source tool (CON-02).
    const scope = await resolveRetrievalScope(user, sourceIds);
    const { chunks } = await hybridSearch({
      workspaceId,
      query,
      sourceIds: scope.sourceIds,
      access: scope,
      projectId: projectId ?? null,
      limit,
      candidates: 30,
      maxPerDocument: 2,
    });

    // Same fields as before (id, content, document_id, similarity, metadata) plus a few more.
    const results = chunks.map((c) => ({
      id: c.id,
      content: c.content,
      document_id: c.documentId,
      source_id: c.sourceId,
      similarity: c.similarity ?? 0,
      score: Math.round(c.score * 1000) / 1000,
      matched_by: c.matchedBy,
      metadata: {
        ...c.metadata,
        document_title: (c.metadata.document_title as string | undefined) ?? c.documentTitle ?? undefined,
        url: (c.metadata.url as string | undefined) ?? c.documentUrl ?? undefined,
        file_type: (c.metadata.file_type as string | undefined) ?? c.documentFileType ?? undefined,
        source_type: (c.metadata.source_type as string | undefined) ?? c.sourceKind ?? undefined,
      },
    }));

    return successResponse({ results });
  } catch (error) {
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) {
      return errorResponse("Unauthorized", 401);
    }
    console.error("POST /api/search error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
