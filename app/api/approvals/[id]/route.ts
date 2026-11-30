/** GET /api/approvals/:id — one approval the caller may see (decider or the asker of an Ask proposal). */
import { auth } from "@/lib/auth-server";
import { prisma } from "@/lib/db";
import { successResponse, errorResponse } from "@/lib/api-response";
import { decidableWhere } from "@/lib/workflows/approvals";
import { routeError, UUID_RE } from "@/app/api/workflows/schema";
import { serializeApprovals } from "../helpers";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { user } = await auth();
    const { id } = await params;
    if (!UUID_RE.test(id)) return errorResponse("Approval not found", 404);
    const row = await prisma.approval.findFirst({ where: { AND: [decidableWhere(user), { id }] } });
    if (!row) return errorResponse("Approval not found", 404);
    const [approval] = await serializeApprovals([row], user);
    return successResponse({ approval });
  } catch (error) {
    return routeError(error, "GET /api/approvals/[id]");
  }
}
