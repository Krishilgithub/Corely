import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { memoryScopeFor } from "@/lib/memory/access";
import { searchMemories } from "@/lib/memory/search";

export const dynamic = "force-dynamic";

/**
 * GET /api/memory/search?q=…&limit=6&projectId=… — semantic memory search, the same retriever Ask uses
 * (vector similarity when embeddings are configured, keywords otherwise), only over memories the
 * caller may see. Active memories only unless includeSuperseded=1.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await requirePermission(Permissions.MEMORY_READ);
    const url = new URL(request.url);
    const q = (url.searchParams.get("q") ?? "").trim().slice(0, 500);
    if (!q) return errorResponse("Add a search query", 400);
    const projectId = url.searchParams.get("projectId");
    const limit = Number(url.searchParams.get("limit") || 6);
    const hits = await searchMemories(await memoryScopeFor(user), q, {
      limit: Number.isFinite(limit) ? limit : 6,
      projectId: projectId && /^[0-9a-f-]{36}$/i.test(projectId) ? projectId : null,
      includeSuperseded: url.searchParams.get("includeSuperseded") === "1",
    });
    return successResponse({ results: hits });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("GET /api/memory/search error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
