/**
 * GET /api/sources/:sourceId/github/repos
 * Repositories the GitHub account behind this source can see, for the sync-scope picker.
 * It calls GitHub with the owner's token, so only someone who may manage the source can use it.
 */

import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { decrypt } from "@/lib/crypto";
import { successResponse, errorResponse } from "@/lib/api-response";
import { getSourceForUser } from "@/lib/source-access";

export const dynamic = "force-dynamic";

interface GitHubRepo {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  updated_at: string;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  try {
    const { sourceId } = await params;
    const user = await requirePermission(Permissions.SOURCES_WRITE);

    const access = await getSourceForUser(user, sourceId);
    if (!access || (!access.canRead && !access.canManage)) return errorResponse("Source not found", 404);
    if (!access.canManage) return errorResponse("Only the person who connected this source or a source admin can change its repositories", 403);
    const { source } = access;

    if (source.type !== "github" || !source.accessToken) {
      return errorResponse("Invalid source type or no access token", 400);
    }

    const reposRes = await fetch("https://api.github.com/user/repos?per_page=100&sort=updated", {
      headers: {
        Authorization: `Bearer ${decrypt(source.accessToken)}`,
        Accept: "application/vnd.github.v3+json",
        "User-Agent": "Corely-App",
      },
    });

    if (!reposRes.ok) {
      // Log the status only: GitHub's error body can echo request details.
      console.error(`[GitHub Repos API] GitHub answered ${reposRes.status}`);
      const status = reposRes.status === 401 || reposRes.status === 403 ? 409 : 502;
      return errorResponse(
        status === 409 ? "GitHub refused the stored token. Reconnect GitHub." : "Failed to fetch repositories from GitHub",
        status,
      );
    }

    const reposData = (await reposRes.json()) as GitHubRepo[];
    const repos = reposData.map((repo) => ({
      id: repo.id,
      name: repo.name,
      fullName: repo.full_name,
      private: repo.private,
      updatedAt: repo.updated_at,
    }));

    return successResponse(repos);
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden: Insufficient permissions") return errorResponse("Forbidden", 403);
    if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) return errorResponse("Unauthorized", 401);
    console.error("[GitHub Repos API] Error:", error);
    return errorResponse("Internal Server Error", 500);
  }
}
