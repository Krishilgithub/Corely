import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { memoryScopeFor } from "@/lib/memory/access";
import { decisionHistory } from "@/lib/memory/search";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/memory/:id/history — the decision history around a memory: every decision on the same
 * topic and the supersede chain, newest first, limited to what the caller may see. `hidden` counts
 * linked decisions the caller can't open.
 */
export async function GET(_req: Request, { params }: Ctx) {
  try {
    const user = await requirePermission(Permissions.MEMORY_READ);
    const { id } = await params;
    if (!/^[0-9a-f-]{36}$/i.test(id)) return errorResponse("Memory not found", 404);
    const history = await decisionHistory(await memoryScopeFor(user), id);
    if (!history) return errorResponse("Memory not found", 404);
    return successResponse(history);
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("GET /api/memory/[id]/history error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
