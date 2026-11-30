/** GET /api/approvals/count — pending approvals the caller may decide (nav badge). */
import { auth } from "@/lib/auth-server";
import { successResponse } from "@/lib/api-response";
import { countPendingFor } from "@/lib/workflows/approvals";
import { routeError } from "@/app/api/workflows/schema";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { user } = await auth();
    return successResponse({ pending: await countPendingFor(user) });
  } catch (error) {
    return routeError(error, "GET /api/approvals/count");
  }
}
