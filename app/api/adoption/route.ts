import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { successResponse, errorResponse } from "@/lib/api-response";
import { authFailure } from "@/lib/compliance/http";
import { workspaceAdoption } from "@/lib/adoption";

export const dynamic = "force-dynamic";

const WINDOWS = [7, 30, 90] as const;

/**
 * GET /api/adoption?days=7|30|90 (settings:manage)
 * Settings → Adoption: people who asked questions, by team; questions Noviant couldn't answer (text only
 * from shared conversations, private ones are counted); recurring words in those; and how many answers
 * drew on each source the caller can read.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await requirePermission(Permissions.SETTINGS_MANAGE);
    const asked = Number(new URL(req.url).searchParams.get("days"));
    const days = (WINDOWS as readonly number[]).includes(asked) ? asked : 30;
    return successResponse(await workspaceAdoption(user, days));
  } catch (error) {
    const auth = authFailure(error);
    if (auth) return auth;
    console.error("GET /api/adoption error:", error instanceof Error ? error.name : "error");
    return errorResponse("Internal Server Error", 500);
  }
}
