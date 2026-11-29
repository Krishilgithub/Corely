import { auth } from "@/lib/auth-server";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getDashboardData, parseDateRange } from "@/app/dashboard/dashboard-data";

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { user, workspace } = await auth();

    const { searchParams } = new URL(request.url);
    const dateRange = parseDateRange(searchParams.get('dateRange'));

    // Same real data the dashboard home page renders. Panels the user's role
    // can't read (sources, signals) come back as null.
    const data = await getDashboardData({
      userId: user.id,
      userName: user.name,
      workspaceId: workspace.id,
      permissions: user.workspaceRole?.permissions,
      roleId: user.roleId,
      dateRange,
    });

    return successResponse(data);
  } catch (error) {
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("GET /api/dashboard error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
